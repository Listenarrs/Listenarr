<!--
  Listenarr - Audiobook Management System
  Copyright (C) 2024-2026 Listenarr Contributors

  Licensed under the GNU Affero General Public License v3 or later.
-->
<template>
  <div class="tab-content">
    <div class="plugins-tab">
      <div class="section-header">
        <h3>Plugins</h3>
        <button class="btn btn-secondary" :disabled="working" @click="load">
          <PhArrowClockwise :class="{ spin: loading || refreshingCatalog }" />
          Refresh
        </button>
      </div>

      <p class="warn">
        Plugins can access the entire server and your browser session. Only install code from
        publishers you trust. Installing, updating or removing a plugin restarts Listenarr.
      </p>

      <!-- Repositories -->
      <div class="card">
        <div class="card-title">Repositories</div>
        <div v-if="!loading && !repositoryUnavailable && !repositories.length" class="muted">
          No repositories added yet.
        </div>
        <div v-for="url in repositories" :key="url" class="row">
          <span class="repo-url" :title="url">{{ url }}</span>
          <button
            class="btn-icon danger"
            :disabled="working"
            title="Remove repository"
            aria-label="Remove repository"
            @click="removeRepo(url)"
          >
            <PhTrash />
          </button>
        </div>
        <div class="add-repo">
          <input
            v-model="newRepoUrl"
            type="url"
            aria-label="Repository HTTPS URL"
            :disabled="working || repositoryUnavailable"
            placeholder="https://example.com/listenarr-plugins.json"
            @keydown.enter="addRepo"
          />
          <button
            class="btn btn-primary"
            :disabled="!newRepoUrl.trim() || working || repositoryUnavailable"
            @click="addRepo"
          >
            <PhPlus />
            Add
          </button>
        </div>
        <div v-if="repoError" role="alert" class="error">{{ repoError }}</div>
      </div>

      <!-- Available / updatable -->
      <div class="card">
        <div class="card-title">Available</div>
        <div v-if="refreshingCatalog" role="status" class="muted">Checking repositories…</div>
        <div v-else-if="catalogError" role="alert" class="error">{{ catalogError }}</div>
        <div
          v-else-if="!loading && !repositoryUnavailable && !error && !available.length"
          class="muted"
        >
          Nothing to install. Add a repository above.
        </div>
        <div v-for="p in available" :key="p.id" class="row plugin">
          <div class="plugin-meta">
            <div class="plugin-name">
              {{ p.name }} <span class="ver">v{{ p.availableVersion ?? p.version }}</span>
              <span v-if="p.status === 'update'" class="badge update">update</span>
            </div>
            <div v-if="p.description" class="plugin-desc">{{ p.description }}</div>
            <div class="plugin-desc">{{ p.id }} · {{ p.repository }}</div>
          </div>
          <button class="btn btn-primary" :disabled="working" @click="changePlugin(p, false)">
            {{ p.status === 'update' ? 'Update' : 'Install' }}
          </button>
        </div>
      </div>

      <!-- Installed -->
      <div class="card">
        <div class="card-title">Installed</div>
        <div v-if="!loading && !error && !installed.length" class="muted">
          No plugins installed.
        </div>
        <div v-for="p in installed" :key="p.id" class="row plugin">
          <div class="plugin-meta">
            <div class="plugin-name">
              {{ p.name }} <span class="ver">v{{ p.version }}</span>
            </div>
            <div v-if="p.description" class="plugin-desc">{{ p.description }}</div>
          </div>
          <button class="btn btn-danger" :disabled="working" @click="changePlugin(p, true)">
            Remove
          </button>
        </div>
      </div>

      <div v-if="error" role="alert" class="error">{{ error }}</div>
    </div>

    <!-- Restart overlay -->
    <div v-if="restarting" role="status" class="restart-overlay">
      <div class="restart-box">
        <PhArrowClockwise class="spin big" />
        <div>Restarting to apply…</div>
        <div class="muted small">Reconnecting</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { PhArrowClockwise, PhPlus, PhTrash } from '@phosphor-icons/vue'
import { showConfirm } from '@/composables/confirmService'
import { pluginBasePath } from '@/plugins'
import { apiService } from '@/services/api'
import { getApiValidationError } from '@/services/apiErrors'
import type { PluginInfo, PluginRestart } from '@/types'

const inventory = ref<PluginInfo[]>([])
const catalog = ref<PluginInfo[]>([])
const refreshingCatalog = ref(false)
const catalogError = ref('')
const repositories = ref<string[]>([])
const newRepoUrl = ref('')
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const repoError = ref('')
const repositoryUnavailable = ref(false)
const restarting = ref(false)
const working = computed(() => busy.value || restarting.value || loading.value)
const available = computed(() => catalog.value.filter((p) => p.status !== 'installed'))
const installed = computed(() => {
  const details = new Map(catalog.value.map((item) => [item.id, item.description]))
  return inventory.value.map((item) => ({
    ...item,
    description: details.get(item.id) ?? item.description,
  }))
})
const lifetime = new AbortController()
const { signal } = lifetime
let catalogRequest: AbortController | undefined
let restartTimer: number | undefined
let restartProbe: AbortController | undefined

function pluginError(reason: unknown, fallback: string): string {
  if (!(reason instanceof Error) || !('status' in reason) || reason.status !== 400) return fallback
  const validation = getApiValidationError(reason)
  return validation?.code === 'plugin_validation' ? validation.message : fallback
}

function cancelCatalog(): void {
  catalogRequest?.abort()
  catalogRequest = undefined
  refreshingCatalog.value = false
}

async function refreshCatalog(): Promise<void> {
  const request = new AbortController()
  catalogRequest = request
  refreshingCatalog.value = true
  try {
    const offers = await apiService.pluginRequest<PluginInfo[]>('/plugins', {
      signal: request.signal,
    })
    if (!request.signal.aborted) catalog.value = offers
  } catch (reason) {
    if (!request.signal.aborted) {
      catalogError.value = pluginError(
        reason,
        'Could not refresh the plugin catalog. Installed plugins are still available.',
      )
    }
  } finally {
    if (catalogRequest === request) {
      catalogRequest = undefined
      refreshingCatalog.value = false
    }
  }
}

async function load(): Promise<void> {
  if (loading.value || signal.aborted) return
  cancelCatalog()
  catalog.value = []
  catalogError.value = ''
  loading.value = true
  error.value = ''
  repoError.value = ''
  try {
    // Finish local reads before fetching remote offers. Never hold the Remove button for a catalog.
    const [sources, packages] = await Promise.allSettled([
      apiService.pluginRequest<string[]>('/plugins/repositories', { signal }),
      apiService.pluginRequest<PluginInfo[]>('/plugins?installedOnly=true', { signal }),
    ])
    if (signal.aborted) return
    repositoryUnavailable.value = sources.status === 'rejected'
    repositories.value = sources.status === 'fulfilled' ? sources.value : []
    if (sources.status === 'rejected') {
      repoError.value = pluginError(
        sources.reason,
        'Could not load repositories. Check the repository configuration and refresh.',
      )
    }
    inventory.value = packages.status === 'fulfilled' ? packages.value : []
    if (packages.status === 'rejected') {
      error.value = pluginError(
        packages.reason,
        'Could not load plugins. Check your administrator session and try again.',
      )
    } else if (repositories.value.length) {
      void refreshCatalog()
    }
  } finally {
    loading.value = false
  }
}

async function addRepo(): Promise<void> {
  const url = newRepoUrl.value.trim()
  if (!url || working.value || repositoryUnavailable.value) return
  await changeRepository(url, false)
}

async function removeRepo(url: string): Promise<void> {
  if (working.value) return
  await changeRepository(url, true)
}

async function changeRepository(url: string, remove: boolean): Promise<void> {
  busy.value = true
  repoError.value = ''
  try {
    await apiService.ensureAntiforgeryForCurrentAuth()
    const endpoint = '/plugins/repositories'
    repositories.value = remove
      ? await apiService.pluginRequest<string[]>(`${endpoint}?url=${encodeURIComponent(url)}`, {
          method: 'DELETE',
          signal,
        })
      : await apiService.pluginRequest<string[]>(endpoint, {
          method: 'POST',
          body: JSON.stringify({ url }),
          signal,
        })
    if (!remove) newRepoUrl.value = ''
    await load()
  } catch (reason) {
    repoError.value = pluginError(
      reason,
      remove
        ? 'Could not remove the repository.'
        : 'Could not add the repository. Check that it is a public HTTPS plugin index without a query or fragment.',
    )
  } finally {
    busy.value = false
  }
}

async function changePlugin(plugin: PluginInfo, remove: boolean): Promise<void> {
  if (working.value) return
  const { id, repository } = plugin
  const version = plugin.availableVersion ?? plugin.version
  const action = remove ? 'Remove' : plugin.status === 'update' ? 'Update' : 'Install'
  busy.value = true
  error.value = ''
  try {
    const message = remove
      ? `Remove ${id} and restart Listenarr?`
      : `${action} ${id} v${version} from ${repository}? This code will run with full server and browser access after Listenarr restarts.`
    const confirmed = await showConfirm(message, `${action} plugin`, {
      danger: true,
      confirmText: action,
    })
    if (!confirmed || signal.aborted) return
    await apiService.ensureAntiforgeryForCurrentAuth()
    const result = remove
      ? await apiService.pluginRequest<PluginRestart>(`/plugins/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          signal,
        })
      : await apiService.pluginRequest<PluginRestart>('/plugins/install', {
          method: 'POST',
          body: JSON.stringify({ id, repository, version }),
          signal,
        })
    if (!result.restarting || !result.instanceId) throw new Error()
    if (!signal.aborted) waitForRestart(result.instanceId)
  } catch (reason) {
    error.value = pluginError(
      reason,
      'Could not confirm the plugin change. Refresh the list before trying again.',
    )
  } finally {
    busy.value = false
  }
}

function waitForRestart(previousInstance: string): void {
  cancelCatalog()
  restarting.value = true
  const deadline = Date.now() + 60_000
  const tick = async (): Promise<void> => {
    const probe = new AbortController()
    restartProbe = probe
    const timeout = window.setTimeout(() => probe.abort(), 5000)
    try {
      const response = await fetch(`${pluginBasePath()}manifest`, {
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
        signal: probe.signal,
      })
      const instance = response.headers.get('X-Listenarr-Instance')
      if (!signal.aborted && response.ok && instance && instance !== previousInstance) {
        window.location.reload()
        return
      }
    } catch {
      // The old process may have stopped before its supervisor brings up the new one.
    } finally {
      window.clearTimeout(timeout)
      restartProbe = undefined
    }
    if (signal.aborted) return
    if (Date.now() < deadline) {
      restartTimer = window.setTimeout(tick, 1000)
    } else {
      restarting.value = false
      error.value = 'Listenarr has not restarted. Check the server, then reload the page.'
    }
  }
  restartTimer = window.setTimeout(tick, 1000)
}

onMounted(load)
onUnmounted(() => {
  lifetime.abort()
  cancelCatalog()
  restartProbe?.abort()
  window.clearTimeout(restartTimer)
})
</script>

<style scoped>
.plugins-tab {
  max-width: 820px;
}
/* Core .btn sets align-items but not justify-content, so text left-aligns when a
   button is wider than its label. Center it. */
.btn {
  justify-content: center;
}
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.5rem;
}
.warn {
  color: #f0ad4e;
  font-size: 13px;
  margin: 0 0 1rem;
}
.card {
  background: #2a2a2a;
  border: 1px solid #3a3a3a;
  border-radius: 8px;
  padding: 16px;
  margin-bottom: 16px;
}
.card-title {
  font-weight: 600;
  margin-bottom: 12px;
  color: #fff;
}
.muted {
  color: #9aa4b2;
  font-size: 13px;
}
.small {
  font-size: 12px;
}
.row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  border-top: 1px solid #333;
}
.row:first-of-type {
  border-top: none;
}
.repo-url {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: #ddd;
}
.add-repo {
  display: flex;
  gap: 8px;
  margin-top: 12px;
}
.add-repo input {
  min-width: 0;
  flex: 1;
  padding: 8px 10px;
  background: #1f1f1f;
  border: 1px solid #444;
  border-radius: 6px;
  color: #fff;
}
.plugin-meta {
  min-width: 0;
  overflow-wrap: anywhere;
  flex: 1;
}
.plugin-name {
  color: #fff;
  font-weight: 500;
}
.plugin-desc {
  color: #9aa4b2;
  font-size: 12px;
  margin-top: 2px;
}
.ver {
  color: #9aa4b2;
  font-weight: 400;
  font-size: 12px;
}
.badge.update {
  margin-left: 6px;
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  background: rgba(243, 156, 18, 0.2);
  color: #f39c12;
  border: 1px solid rgba(243, 156, 18, 0.4);
}
.btn-icon.danger {
  background: none;
  border: none;
  color: #e74c3c;
  cursor: pointer;
  display: inline-flex;
  padding: 4px;
}
.btn-icon.danger:hover {
  color: #c0392b;
}
.error {
  color: #e74c3c;
  font-size: 13px;
  margin-top: 8px;
}
.spin {
  animation: lp-spin 1s linear infinite;
}
.spin.big {
  font-size: 32px;
}
@keyframes lp-spin {
  to {
    transform: rotate(360deg);
  }
}
.restart-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}
.restart-box {
  background: #2a2a2a;
  border: 1px solid #3a3a3a;
  border-radius: 10px;
  padding: 28px 40px;
  text-align: center;
  color: #fff;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
</style>
