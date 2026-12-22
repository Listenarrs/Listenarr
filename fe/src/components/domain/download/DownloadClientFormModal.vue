<!--
  Listenarr - Audiobook Management System
  Copyright (C) 2024-2026 Listenarr Contributors

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published
  by the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program. If not, see <https://www.gnu.org/licenses/>.
-->
<template>
  <Modal
    :visible="visible"
    :title="editingClient ? 'Edit Download Client' : 'Add Download Client'"
    :showClose="false"
    size="lg"
    @close="closeModal"
  >
    <template #header>
      <ModalHeader
        :title="
          (editingClient ? 'Edit Download Client' : 'Add Download Client') +
          ' - ' +
          formData.type.toUpperCase()
        "
        :icon="PhDownload"
        @close="closeModal"
      />
    </template>

    <template #default>
      <ModalBody>
        <form @submit.prevent="handleSubmit">
          <!-- Activation -->
          <FormSection title="Activation" :icon="PhToggleRight">
            <div class="checkbox-group">
              <Checkbox v-model="formData.isEnabled">
                <strong>Enable</strong>
                <small>Enable this download client</small>
              </Checkbox>
            </div>
          </FormSection>

          <FormSection title="Basic" :icon="PhInfo">
            <div class="form-group">
              <label for="name">Name *</label>
              <input
                id="name"
                v-model="formData.name"
                type="text"
                required
                placeholder="e.g., SABnzbd, qBittorrent"
              />
            </div>

            <div class="form-group">
              <label for="type">Type *</label>
              <select id="type" v-model="formData.type" required @change="onTypeChange">
                <option value="qbittorrent">qBittorrent</option>
                <option value="transmission">Transmission</option>
                <option value="deluge">Deluge</option>
                <option value="sabnzbd">SABnzbd</option>
                <option value="nzbget">NZBGet</option>
              </select>
            </div>

            <div class="form-group">
              <label for="host">Host *</label>
              <input
                id="host"
                v-model="formData.host"
                type="text"
                required
                :placeholder="getHostPlaceholder()"
              />
            </div>

            <div class="form-group">
              <label for="port">Port *</label>
              <input
                id="port"
                v-model.number="formData.port"
                type="number"
                required
                min="1"
                max="65535"
                :placeholder="getPortPlaceholder()"
              />
              <small>{{ getPortHelpText() }}</small>
            </div>

            <div class="form-group">
              <label for="downloadPath">Download Path</label>
              <input
                id="downloadPath"
                v-model="formData.downloadPath"
                type="text"
                placeholder="Leave blank to use client's default"
              />
              <small
                >Optional: Override the download client's default save path. Leave blank to use the
                client's configured download directory.</small
              >
            </div>

            <div class="checkbox-group">
              <Checkbox v-model="formData.useSSL">
                <strong>Use SSL</strong>
                <small>{{ `Use secure connection when connecting to ${formData.type}` }}</small>
              </Checkbox>
            </div>

            <div class="form-group" v-if="showUrlBase">
              <label for="urlBase">URL Base</label>
              <input
                id="urlBase"
                v-model="formData.urlBase"
                type="text"
                :placeholder="getUrlBasePlaceholder()"
              />
              <small v-if="formData.type === 'qbittorrent'"
                >Path prefix for qBittorrent instances behind a reverse proxy (e.g.
                <code>/qbittorrent</code>). Must match the prefix your reverse proxy strips before
                forwarding to qBittorrent's own root-relative API - qBittorrent itself has no
                built-in base path setting. Leave blank if qBittorrent is reachable directly at the
                host/port above.</small
              >
              <small v-else-if="formData.type === 'deluge'"
                >Optional reverse proxy prefix for Deluge Web. The JSON-RPC endpoint will be
                <code>/json</code> under this path.</small
              >
              <small v-else
                >RPC path for the Transmission endpoint. Default is <code>/transmission/rpc</code>.
                Some seedbox providers use a custom path (e.g. <code>/rpc</code>).</small
              >
            </div>
          </FormSection>

          <!-- Authentication -->
          <FormSection title="Authentication" :icon="PhLock" v-if="requiresAuth">
            <div class="form-group" v-if="requiresApiKey">
              <label for="apiKey">API Key *</label>
              <PasswordInput
                id="apiKey"
                v-model="formData.apiKey"
                autocomplete="off"
                placeholder="********"
                required
                class="admin-input"
              />
            </div>

            <div v-else>
              <div class="form-group">
                <label for="username">Username</label>
                <input
                  id="username"
                  v-model="formData.username"
                  type="text"
                  placeholder="admin"
                  :required="formData.type === 'nzbget'"
                />
                <small v-if="formData.type === 'nzbget'"
                  >Required when NZBGet authentication is enabled.</small
                >
              </div>

              <div class="form-group">
                <label for="password">Password</label>
                <PasswordInput
                  id="password"
                  v-model="formData.password"
                  :placeholder="
                    props.editingClient && !formData.password ? '(Saved password)' : '********'
                  "
                  :required="formData.type === 'nzbget'"
                  class="admin-input"
                />
                <small v-if="formData.type === 'nzbget'"
                  >Use the NZBGet RPC password (default: nzbget).</small
                >
              </div>
            </div>
          </FormSection>

          <!-- Category & Tags -->
          <FormSection :title="isUsenet ? 'Category' : 'Category & Tags'" :icon="PhTag">
            <div class="form-group">
              <label for="category">Category</label>
              <input
                id="category"
                v-model="formData.category"
                type="text"
                :placeholder="isUsenet ? 'e.g., audiobooks' : 'e.g., audiobooks'"
              />
              <small>{{ getCategoryHelp() }}</small>
            </div>

            <div class="form-group" v-if="!isUsenet">
              <label for="tags">Tags</label>
              <input
                id="tags"
                v-model="formData.tags"
                type="text"
                placeholder="Leave blank to use with all series"
              />
              <small
                >Only use this download client for series with at least one matching tag. Leave
                blank to use with all series.</small
              >
            </div>
          </FormSection>

          <!-- Priority -->
          <FormSection title="Priority" :icon="PhSortAscending" v-if="isUsenet">
            <div class="form-group">
              <label for="recentPriority">Priority</label>
              <!--
                These values are the ones the planners actually accept. The list used to offer
                Default, Last and First, which intersect with nothing the switch statements in
                NzbgetRequestPlanner and SabnzbdAddRequestPlanner match, so every choice other
                than Default fell through to normal.
              -->
              <select id="recentPriority" v-model="formData.recentPriority">
                <option value="default">Default</option>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="force">Very High</option>
              </select>
              <small
                >Priority to give a download when it is sent to the client. Default leaves the
                priority to SABnzbd's category; NZBGet is always sent Normal.</small
              >
            </div>
          </FormSection>

          <!-- Client Specific Settings -->
          <FormSection title="Completed Download Handling" :icon="PhCheckSquare">
            <div class="form-group" v-if="formData.type === 'deluge'">
              <label for="postImportCategory">Post-import Category</label>
              <input
                id="postImportCategory"
                v-model="formData.postImportCategory"
                type="text"
                placeholder="Leave blank to keep the current category"
              />
              <small
                >Label to apply after a successful import. Requires Deluge's Label plugin; missing
                labels are created automatically. Use lowercase letters, numbers, '.', '_' or
                '-'.</small
              >
            </div>
            <div class="form-group">
              <label for="removeCompletedDownloads">Completed Download Action</label>
              <select id="removeCompletedDownloads" v-model="formData.removeCompletedDownloads">
                <option value="none">None - Keep in client</option>
                <option value="remove">Remove - Remove from client</option>
                <option value="remove_and_delete">
                  Remove and Delete - Remove from client and delete files
                </option>
              </select>
              <small
                >Action to take after a download is successfully imported. "Remove and Delete" will
                delete the downloaded files from the download client after import.</small
              >
            </div>
          </FormSection>

          <FormSection title="Advanced Settings" :icon="PhWrench" v-if="formData.type === 'deluge'">
            <div class="checkbox-group">
              <Checkbox v-model="formData.addPaused">
                <strong>Add paused</strong>
                <small>Add new torrents paused so you can start them manually in Deluge.</small>
              </Checkbox>
            </div>
          </FormSection>

          <FormSection
            title="Advanced Settings"
            :icon="PhWrench"
            v-if="formData.type === 'qbittorrent'"
          >
            <div class="form-group">
              <label for="initialState">Initial State</label>
              <select id="initialState" v-model="formData.initialState">
                <option value="default">Default</option>
                <option value="start">Start</option>
                <option value="forceStart">Force Start</option>
                <option value="pause">Pause</option>
              </select>
              <small
                >Initial state for torrents added to qBittorrent. Note that Forced Torrents do not
                abide by seed restrictions</small
              >
            </div>

            <div class="checkbox-group">
              <Checkbox v-model="formData.sequentialOrder">
                <strong>Sequential Order</strong>
                <small>Download in sequential order (qBittorrent 4.1.0+)</small>
              </Checkbox>
            </div>

            <div class="checkbox-group">
              <Checkbox v-model="formData.firstAndLastFirst">
                <strong>First and Last First</strong>
                <small>Download first and last pieces first (qBittorrent 4.1.0+)</small>
              </Checkbox>
            </div>

            <div class="form-group">
              <label for="contentLayout">Content Layout</label>
              <select id="contentLayout" v-model="formData.contentLayout">
                <option value="default">Default</option>
                <option value="original">Original</option>
                <option value="subfolder">Create Subfolder</option>
                <option value="nosubfolder">Don't Create Subfolder</option>
              </select>
              <small
                >Whether to use the original layout from the torrent, always create a subfolder, or
                leave it to qBittorrent's own configured content layout (Default)</small
              >
            </div>
          </FormSection>

          <!-- Remote Path Mappings (only for existing clients) -->
          <FormSection title="Remote Path Mappings" :icon="PhFolder" v-if="editingClient?.id">
            <div class="form-group">
              <label for="remoteMappings">Select Remote Path Mappings</label>
              <select id="remoteMappings" v-model="formData.remotePathMappingIds" multiple size="5">
                <option v-for="m in remotePathMappings" :key="m.id" :value="m.id">
                  {{ m.name }} — {{ m.remotePath }}
                </option>
              </select>
              <small
                >Choose one or more remote path mappings to apply for this download client (Shift +
                Click to select multiple). If none selected, no mapping will be applied.</small
              >
            </div>
          </FormSection>
        </form>
      </ModalBody>
    </template>

    <template #footer>
      <ModalFooter :showCancel="false">
        <template #left>
          <button type="button" class="btn btn-danger" @click="handleDelete" v-if="editingClient">
            <PhTrash /> Delete
          </button>
          <button type="button" class="cancel-button" @click="closeModal"><PhX /> Cancel</button>
        </template>
        <template #default>
          <button type="button" class="btn btn-info" @click="testConnection" :disabled="testing">
            <PhSpinner v-if="testing" class="ph-spin" />
            <PhGear v-else /> {{ testing ? 'Testing...' : 'Test' }}
          </button>
          <button type="button" class="btn btn-primary" @click="handleSubmit" :disabled="saving">
            <PhSpinner v-if="saving" class="ph-spin" />
            <PhFloppyDisk v-else /> {{ saving ? 'Saving...' : 'Save' }}
          </button>
        </template>
      </ModalFooter>
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { getApiDisplayMessage } from '@/services/apiErrors'
import { ref, computed, watch } from 'vue'
import PasswordInput from '@/components/form/PasswordInput.vue'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@/components/feedback'
import {
  PhX,
  PhTrash,
  PhSpinner,
  PhGear,
  PhFloppyDisk,
  PhDownload,
  PhInfo,
  PhLock,
  PhTag,
  PhSortAscending,
  PhCheckSquare,
  PhWrench,
  PhFolder,
  PhToggleRight,
} from '@phosphor-icons/vue'
import Checkbox from '@/components/form/Checkbox.vue'
import FormSection from '@/components/settings/FormSection.vue'
import type { DownloadClientConfiguration, DownloadClientSettings } from '@/types'
import { useToast } from '@/services/toastService'
import { useConfigurationStore } from '@/stores/configuration'
import { getRemotePathMappings, testDownloadClient } from '@/services/api'
import { logger } from '@/utils/logger'
import type { RemotePathMapping } from '@/types'

interface Props {
  visible: boolean
  editingClient: DownloadClientConfiguration | null
}

interface Emits {
  (e: 'close'): void
  (e: 'saved'): void
  (e: 'delete', id: string): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
const configStore = useConfigurationStore()
const toast = useToast()

const saving = ref(false)
const testing = ref(false)

const defaultFormData = {
  name: '',
  type: 'qbittorrent' as 'qbittorrent' | 'transmission' | 'deluge' | 'sabnzbd' | 'nzbget',
  host: '',
  port: 8080,
  username: '',
  password: '',
  apiKey: '',
  downloadPath: '',
  useSSL: false,
  isEnabled: true,
  category: '',
  postImportCategory: '',
  addPaused: false,
  tags: '',
  recentPriority: 'default',
  removeCompletedDownloads: 'none',
  initialState: 'default',
  sequentialOrder: false,
  firstAndLastFirst: false,
  contentLayout: 'default',
  urlBase: '',
  settings: {},
  remotePathMappingIds: [] as number[],
}

const formData = ref({ ...defaultFormData })

const remotePathMappings = ref<RemotePathMapping[]>([])

const loadRemotePathMappings = async () => {
  try {
    remotePathMappings.value = await getRemotePathMappings()
  } catch {
    logger.debug('Failed to load remote path mappings')
    remotePathMappings.value = []
  }
}

const normalizeHost = (value: string): string => {
  const trimmed = (value || '').trim()
  if (!trimmed) return ''

  const withoutScheme = trimmed.replace(/^[a-z]+:\/\//i, '')
  const withoutTrailingSlashes = withoutScheme.replace(/\/+$/, '')
  const firstSlash = withoutTrailingSlashes.indexOf('/')

  return firstSlash >= 0 ? withoutTrailingSlashes.slice(0, firstSlash) : withoutTrailingSlashes
}

const PRIORITY_OPTIONS = ['default', 'low', 'normal', 'high', 'force'] as const

// Stored rows still carry the values the old list offered. `last` and `first` are not in the new
// list and are not in either planner's switch, so before this change both were sent as Normal by
// SABnzbd and NZBGet alike. Reading them back as `normal` keeps the wire behaviour identical and
// stops the select rendering with nothing chosen, which is what a value outside its own option
// list does. Anything else unrecognised falls back the same way `default` always did.
const normalizeRecentPriority = (stored: unknown): string => {
  const value = typeof stored === 'string' ? stored.trim().toLowerCase() : ''
  if (!value) return 'default'
  if (value === 'last' || value === 'first') return 'normal'
  return (PRIORITY_OPTIONS as readonly string[]).includes(value) ? value : 'default'
}

const isUsenet = computed(() => {
  return formData.value.type === 'sabnzbd' || formData.value.type === 'nzbget'
})

const requiresAuth = computed(() => {
  return true // All clients require some form of auth
})

const requiresApiKey = computed(() => {
  return formData.value.type === 'sabnzbd'
})

const getHostPlaceholder = () => {
  const placeholders: Record<string, string> = {
    qbittorrent: 'qbittorrent.tld.com',
    transmission: 'transmission.tld.com',
    deluge: 'deluge.tld.com',
    sabnzbd: 'sabnzbd.tld.com',
    nzbget: 'nzbget.tld.com',
  }
  return placeholders[formData.value.type] || 'localhost'
}

const getPortPlaceholder = () => {
  const ports: Record<string, number> = {
    qbittorrent: 8080,
    transmission: 9091,
    deluge: 8112,
    sabnzbd: 8080,
    nzbget: 6789,
  }
  return ports[formData.value.type]?.toString() || '8080'
}

const getPortHelpText = () => {
  const hints: Record<string, string> = {
    transmission:
      'RPC port (default: 9091). This is not the web UI port if you changed it separately.',
    deluge: 'Deluge Web UI port (default: 8112). The adapter uses Deluge Web JSON-RPC at /json.',
    qbittorrent: 'Web UI port (default: 8080). Found in qBittorrent → Options → Web UI.',
    sabnzbd: 'Web interface port (default: 8080). Found in SABnzbd → Config → General.',
    nzbget: 'Web interface port (default: 6789). Found in NZBGet → Settings → Connection.',
  }
  return hints[formData.value.type] || 'Port the download client is listening on.'
}

const showUrlBase = computed(() => {
  return ['transmission', 'qbittorrent', 'deluge'].includes(formData.value.type)
})

const getUrlBasePlaceholder = () => {
  if (formData.value.type === 'deluge') return '/deluge'
  return formData.value.type === 'qbittorrent' ? '/qbittorrent' : '/transmission/rpc'
}

const getCategoryHelp = () => {
  if (isUsenet.value) {
    return 'Adding a category specific to Listenarr avoids conflicts with unrelated non-Listenarr downloads. Using a category is optional, but strongly recommended.'
  }
  if (formData.value.type === 'deluge') {
    return 'Adding a category specific to Listenarr avoids conflicts with unrelated downloads. Deluge category support requires the Label plugin to be enabled.'
  }
  return 'Adding a category specific to Listenarr avoids conflicts with unrelated downloads.'
}

const onTypeChange = () => {
  // Update default port when type changes
  const defaultPorts: Record<string, number> = {
    qbittorrent: 8080,
    transmission: 9091,
    deluge: 8112,
    sabnzbd: 8080,
    nzbget: 6789,
  }
  formData.value.port = defaultPorts[formData.value.type] || 8080

  if (formData.value.type === 'sabnzbd') {
    formData.value.username = ''
    formData.value.password = ''
  } else {
    formData.value.apiKey = ''
    if (formData.value.type === 'deluge' && !formData.value.category)
      formData.value.category = 'listenarr'
  }
}

// Watch for editing client changes
watch(
  () => props.editingClient,
  (newClient) => {
    if (newClient) {
      const settings = newClient.settings as DownloadClientSettings
      formData.value = {
        name: newClient.name,
        type: newClient.type,
        host: normalizeHost(newClient.host),
        port: newClient.port,
        username: newClient.username || '',
        password: newClient.password || '',
        apiKey: (settings?.apiKey as string) || '',
        downloadPath: newClient.downloadPath,
        useSSL: newClient.useSSL,
        isEnabled: newClient.isEnabled,
        category: (settings?.category as string) || '',
        postImportCategory: settings?.postImportCategory || '',
        addPaused: settings?.addPaused === true,
        tags: (settings?.tags as string) || '',
        recentPriority: normalizeRecentPriority(settings?.recentPriority),
        removeCompletedDownloads:
          newClient.removeCompletedDownloads ||
          (settings?.removeCompletedDownloads as string) ||
          'none',
        initialState: (settings?.initialState as string) || 'default',
        sequentialOrder: (settings?.sequentialOrder as boolean) || false,
        firstAndLastFirst: (settings?.firstAndLastFirst as boolean) || false,
        contentLayout: (settings?.contentLayout as string) || 'default',
        urlBase: (settings?.urlBase as string) || '',
        settings: newClient.settings || {},
        remotePathMappingIds:
          settings && settings.remotePathMappingIds ? settings.remotePathMappingIds : [],
      }
      // Load available mappings when editing a client so the dropdown can show options
      void loadRemotePathMappings()
    } else {
      formData.value = { ...defaultFormData }
    }
  },
  { immediate: true },
)

const closeModal = () => {
  formData.value = { ...defaultFormData }
  emit('close')
}

const testConnection = async () => {
  testing.value = true
  try {
    // Build config for testing with proper settings structure.
    // When editing an existing client, include id so the backend can reuse
    // saved credentials (for example password/apiKey) if the form input is left blank.
    const configToTest: Partial<DownloadClientConfiguration> = {
      ...(props.editingClient?.id ? { id: props.editingClient.id } : {}),
      name: formData.value.name,
      type: formData.value.type,
      host: normalizeHost(formData.value.host),
      port: formData.value.port,
      username: formData.value.username || '',
      password: formData.value.password || '',
      downloadPath: formData.value.downloadPath || '',
      useSSL: formData.value.useSSL,
      isEnabled: formData.value.isEnabled,
      removeCompletedDownloads: formData.value.removeCompletedDownloads,
      settings: {
        ...(formData.value.type === 'sabnzbd' && formData.value.apiKey
          ? { apiKey: formData.value.apiKey }
          : {}),
        ...(showUrlBase.value && formData.value.urlBase ? { urlBase: formData.value.urlBase } : {}),
        ...(formData.value.category && { category: formData.value.category }),
        ...(formData.value.type === 'deluge' && {
          addPaused: formData.value.addPaused,
          ...(formData.value.postImportCategory.trim() && {
            postImportCategory: formData.value.postImportCategory.trim(),
          }),
        }),
        ...(formData.value.tags && { tags: formData.value.tags }),
        recentPriority: formData.value.recentPriority,
        initialState: formData.value.initialState,
        sequentialOrder: formData.value.sequentialOrder,
        firstAndLastFirst: formData.value.firstAndLastFirst,
        contentLayout: formData.value.contentLayout,
        ...(formData.value.remotePathMappingIds && formData.value.remotePathMappingIds.length > 0
          ? { remotePathMappingIds: formData.value.remotePathMappingIds }
          : {}),
      },
    }

    const result = await testDownloadClient(configToTest)
    if (result.success) {
      toast.success(
        'Connection successful',
        result.message || 'Download client connection test successful',
      )
    } else {
      toast.error('Connection failed', result.message || 'Failed to connect to download client')
    }
  } catch {
    logger.error('Failed to test download client connection')
    toast.error('Test failed', 'An error occurred while testing the download client connection')
  } finally {
    testing.value = false
  }
}

const handleSubmit = async () => {
  saving.value = true
  try {
    // Generate a simple UUID fallback
    const generateId = () => {
      return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
    }

    const clientConfig: DownloadClientConfiguration = {
      id: props.editingClient?.id || generateId(),
      name: formData.value.name,
      type: formData.value.type,
      host: normalizeHost(formData.value.host),
      port: formData.value.port,
      username: formData.value.username || '',
      password: formData.value.password || '',
      downloadPath: formData.value.downloadPath || '',
      useSSL: formData.value.useSSL,
      isEnabled: formData.value.isEnabled,
      removeCompletedDownloads: formData.value.removeCompletedDownloads,
      settings: {
        ...(formData.value.type === 'sabnzbd' && formData.value.apiKey
          ? { apiKey: formData.value.apiKey }
          : {}),
        ...(showUrlBase.value && formData.value.urlBase ? { urlBase: formData.value.urlBase } : {}),
        ...(formData.value.category && { category: formData.value.category }),
        ...(formData.value.type === 'deluge' && {
          addPaused: formData.value.addPaused,
          ...(formData.value.postImportCategory.trim() && {
            postImportCategory: formData.value.postImportCategory.trim(),
          }),
        }),
        ...(formData.value.tags && { tags: formData.value.tags }),
        recentPriority: formData.value.recentPriority,
        initialState: formData.value.initialState,
        sequentialOrder: formData.value.sequentialOrder,
        firstAndLastFirst: formData.value.firstAndLastFirst,
        contentLayout: formData.value.contentLayout,
        ...(formData.value.remotePathMappingIds && formData.value.remotePathMappingIds.length > 0
          ? { remotePathMappingIds: formData.value.remotePathMappingIds }
          : {}),
      },
    }

    await configStore.saveDownloadClientConfiguration(clientConfig)
    toast.success(
      'Saved',
      `Download client ${props.editingClient ? 'updated' : 'created'} successfully`,
    )

    emit('saved')
    closeModal()
  } catch (error) {
    logger.error('Failed to save download client')
    toast.error(
      'Save failed',
      `Failed to save download client: ${getApiDisplayMessage(error, 'Unknown error')}`,
    )
  } finally {
    saving.value = false
  }
}

const handleDelete = () => {
  if (props.editingClient) {
    emit('delete', props.editingClient.id)
    closeModal()
  }
}
</script>

<style scoped>
/* Modal-specific styling moved to shared `modals.css` */
.modal-body {
  padding: 2rem;
  overflow-y: auto;
  flex: 1;
}

.form-section {
  margin-bottom: 2rem;
}

.form-section:last-child {
  margin-bottom: 0;
}

.form-section h3 {
  color: #fff;
  font-size: 1.1rem;
  margin: 0 0 1rem 0;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid #444;
}

.form-group {
  margin-bottom: 1.5rem;
}

.form-group:last-child {
  margin-bottom: 0;
}

.form-group label {
  display: block;
  color: #fff;
  font-weight: 500;
  font-size: 0.95rem;
}

.form-group input,
.form-group select {
  width: 100%;
  padding: 0.75rem;
  background-color: #1a1a1a;
  border: 1px solid #444;
  border-radius: 6px;
  color: #fff;
  font-size: 0.95rem;
  transition: all 0.2s;
}

.form-group input:focus,
.form-group select:focus {
  outline: none;
  border-color: var(--brand-focus);
  box-shadow: 0 0 0 3px rgba(var(--brand-rgb), 0.1);
}

.form-group small {
  display: block;
  margin-top: 0.5rem;
  color: #999;
  font-size: 0.85rem;
}

/* Download client modal overrides */
.checkbox-group label:hover {
  border-color: var(--brand-500);
  background-color: #222;
}
.checkbox-group label span {
  flex: 1;
}

/* modal-footer styles are centralized in src/assets/modals.css; this modal prefers space-between layout */
.modal-footer {
  justify-content: space-between;
}

/* Buttons are centralized in `src/assets/buttons.css`. Use `.btn`, `.btn-danger` and layout helpers here when necessary. */

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-danger:hover:not(:disabled) {
  background-color: #d32f2f;
  transform: translateY(-1px);
}

/* Button color variants centralized in `src/assets/modals.css` - use `.btn` / `.btn-primary` */

.ph-spin {
  animation: spin 1s linear infinite;
}

/* @keyframes spin is centralized in src/assets/animations.css */

@media (max-width: 768px) {
  .modal-overlay {
    padding: 1rem;
  }

  .modal-footer {
    flex-wrap: wrap;
  }

  .btn {
    flex: 1;
    justify-content: center;
    min-width: 120px;
  }

  .btn-danger {
    flex-basis: 100%;
  }
}
</style>
