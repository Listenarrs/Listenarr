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
  <div class="import-footer">
    <div class="footer-left">
      <label class="footer-label">
        Monitor:
        <select v-model="store.monitor" class="mode-select" :disabled="isImporting">
          <option value="all">All</option>
          <option value="none">None</option>
        </select>
      </label>
      <label v-if="qualityProfiles.length" class="footer-label">
        Quality profile for new books
        <select v-model="qualityProfileId" class="mode-select" :disabled="isImporting">
          <option :value="null" disabled>Select a quality profile</option>
          <option v-for="profile in qualityProfiles" :key="profile.id" :value="profile.id">
            {{ profile.name }}{{ profile.isDefault ? ' (Default)' : '' }}
          </option>
        </select>
      </label>
      <span v-else-if="qualityProfilesLoaded" class="footer-label">
        To import new books, set up a profile in
        <RouterLink :to="{ path: '/settings', hash: '#quality-profiles' }"
          >Settings → Quality Profiles</RouterLink
        >.
      </span>
      <label class="footer-label">
        On import:
        <select v-model="store.action" class="mode-select" :disabled="isImporting">
          <option value="none">Leave files in place</option>
          <option value="move">Move</option>
          <option value="hardlink/copy">Hardlink / Copy</option>
        </select>
        <div v-if="store.action != 'none'">
          <label class="footer-label"
            >to
            <select
              v-model="destinationFolderId"
              class="mode-select destination-select"
              :disabled="isImporting"
            >
              <option :value="null" disabled>Select a folder</option>
              <option v-for="f in props.folders" :key="f.id" :value="f.id">
                {{ f.path }}
              </option>
            </select>
          </label>
        </div>
        <span v-else>Files will be added to the library without being moved or copied</span>
      </label>

      <div v-if="store.metadataFetchCount > 100" class="rate-limit-warning">
        <PhWarning :size="14" />
        {{ store.metadataFetchCount }} API lookups - rate limit: 150/window
      </div>

      <div
        v-if="usesCopyAndRetainMovePolicy"
        class="move-policy-warning"
        data-testid="move-policy-warning"
      >
        <PhWarning :size="16" />
        <span>
          This storage cannot prove durable file identity. Move will copy the selected files and
          retain the source; Listenarr will not attempt source cleanup.
        </span>
      </div>
    </div>

    <div class="footer-center">
      <!-- Canary's rule (issue #1289 changes it), plus: not while the failure panel hides the rows
           (the latest scan failed or was canceled), as for Import -->
      <!-- A disabled button shows no tooltip of its own and takes no focus: its wrapper says why -->
      <DisabledReason
        v-if="store.hasUnprocessedItems && !store.isProcessing && !unfinishedScan"
        data-testid="footer-start-matching-wrap"
        action-name="Start Matching"
        :reason="resultsUpdatingReason"
      >
        <button
          class="btn btn-secondary btn-sm"
          :disabled="isImporting || resultsUpdating"
          @click="store.startProcessing()"
        >
          <PhPlay :size="14" />
          Start Matching
        </button>
      </DisabledReason>

      <template v-if="store.isProcessing">
        <PhSpinner class="ph-spin" :size="14" />
        <span class="processing-label">
          Processing {{ store.processedCount }} / {{ store.itemList.length }}...
        </span>
        <button
          class="btn btn-secondary btn-sm"
          :disabled="isImporting"
          @click="store.stopProcessing()"
        >
          <PhStop :size="14" />
          Cancel
        </button>
      </template>
    </div>

    <div class="footer-right">
      <span v-if="displayImportCount > 0" class="selected-label">
        {{ displayImportCount }} selected
      </span>
      <!-- A disabled button shows no tooltip of its own (Firefox) and takes no focus: its wrapper
           says why -->
      <DisabledReason
        data-testid="footer-import-wrap"
        action-name="Import"
        :reason="importDisabledReason"
      >
        <button
          class="btn btn-primary"
          :disabled="
            !!unfinishedScan ||
            store.selectedCount === 0 ||
            store.isProcessing ||
            store.findMatchSearching ||
            resultsUpdating ||
            isImporting ||
            !filesystemReadinessStore.filesystemReady ||
            destinationMissing ||
            qualityProfileMissing
          "
          @click="handleImport"
        >
          <PhSpinner v-if="isImporting" class="ph-spin" :size="14" />
          <PhDownload v-else :size="14" />
          {{ importButtonLabel }}
        </button>
      </DisabledReason>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { PhWarning, PhPlay, PhStop, PhSpinner, PhDownload } from '@phosphor-icons/vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useConfigurationStore } from '@/stores/configuration'
import { useToast } from '@/services/toastService'
import DisabledReason from '@/components/ui/DisabledReason.vue'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder } from '@/types'

const props = defineProps<{
  folders: RootFolder[]
  sourceFolder?: RootFolder
  // The folder's latest scan ended without results, failed or canceled: its panel hides the rows,
  // whose books can't be imported unseen
  unfinishedScan?: 'failed' | 'canceled' | null
}>()

const store = useLibraryImportStore()
const configStore = useConfigurationStore()
const filesystemReadinessStore = useFilesystemReadinessStore()
const toast = useToast()

// In the store, so the choice outlives the page: the first folder until one is chosen; none when the
// chosen one was removed since, so that Move or Copy never goes to another folder unnoticed
const destinationFolderId = computed({
  get: () => {
    if (store.destinationFolderId === null) return props.folders[0]?.id ?? null
    return props.folders.some((folder) => folder.id === store.destinationFolderId)
      ? store.destinationFolderId
      : null
  },
  set: (id: number | null) => {
    store.destinationFolderId = id
  },
})
const isImporting = ref(false)
const importingCount = ref(0)
const qualityProfiles = computed(() => configStore.qualityProfiles)
// In the store, like the destination folder: the default profile until one is chosen; none when the
// chosen one was removed since, so that new books never get another profile unnoticed
const qualityProfileId = computed({
  get: () => {
    if (store.qualityProfileId === null) {
      return qualityProfiles.value.find((profile) => profile.isDefault)?.id ?? null
    }
    return qualityProfiles.value.some((profile) => profile.id === store.qualityProfileId)
      ? store.qualityProfileId
      : null
  },
  set: (id: number | null) => {
    store.qualityProfileId = id
  },
})
const qualityProfilesLoaded = ref(false)

onMounted(async () => {
  await configStore.loadQualityProfiles()
  qualityProfilesLoaded.value = true
})

const destinationMissing = computed(
  () => store.action !== 'none' && destinationFolderId.value === null,
)

// The profile chosen earlier was removed since: importing without one would give new books the
// server's default profile unnoticed. With no profile left at all, the select is hidden and the
// server refuses new books itself, so Import stays available for books already in the library.
const qualityProfileMissing = computed(
  () =>
    qualityProfiles.value.length > 0 &&
    store.qualityProfileId !== null &&
    qualityProfileId.value === null,
)

// The results area is greyed (under the wheel, then through the reveal): the rows are about to change,
// so nothing starts on them. A Start Matching already running is not interrupted
const resultsUpdating = computed(() => store.resultsReveal.pending || store.resultsReveal.revealing)
const resultsUpdatingReason = computed(() =>
  resultsUpdating.value ? 'Wait: the results are being updated' : undefined,
)

const importDisabledReason = computed(() => {
  if (resultsUpdatingReason.value) return resultsUpdatingReason.value
  if (props.unfinishedScan === 'failed')
    return 'The last scan of this folder failed: scan it again to import its books'
  if (props.unfinishedScan === 'canceled')
    return 'The last scan of this folder was canceled: scan it again to import its books'
  if (!filesystemReadinessStore.filesystemReady) {
    return 'Available after library filesystem initialization completes'
  }
  if (destinationMissing.value) return 'Select the folder to import into'
  return qualityProfileMissing.value ? 'Select the quality profile for new books' : undefined
})

const destinationPath = computed(() => {
  if (store.action == 'none') return ''
  return props.folders.find((f) => f.id === destinationFolderId.value)?.path ?? ''
})

const destinationFolder = computed(() =>
  props.folders.find((folder) => folder.id === destinationFolderId.value),
)

const usesCopyAndRetainMovePolicy = computed(() => {
  if (store.action !== 'move') return false

  return [props.sourceFolder, destinationFolder.value].some(
    (folder) => folder?.canPublishNewFiles === true && folder.canMutateFilesystem === false,
  )
})

// The rows of a failed latest scan are hidden behind its failure: none counts as selected
const displayImportCount = computed(() => {
  if (props.unfinishedScan) return 0
  return isImporting.value ? importingCount.value : store.selectedCount
})

const importButtonLabel = computed(() => {
  const count = displayImportCount.value
  const noun = `Book${count !== 1 ? 's' : ''}`
  if (isImporting.value) {
    return `Importing ${count > 0 ? count : ''} ${noun}...`.replace(/\s+/g, ' ').trim()
  }

  return `Import ${count > 0 ? count : ''} ${noun}`.replace(/\s+/g, ' ').trim()
})

async function handleImport() {
  if (
    isImporting.value ||
    store.selectedCount === 0 ||
    !filesystemReadinessStore.filesystemReady ||
    destinationMissing.value ||
    qualityProfileMissing.value
  ) {
    return
  }

  importingCount.value = store.selectedCount
  isImporting.value = true

  try {
    const {
      imported,
      errors,
      warnings = [],
    } = await store.importSelected(destinationPath.value, qualityProfileId.value ?? undefined)

    if (imported > 0) {
      let msg = `${imported} book${imported !== 1 ? 's' : ''} imported`
      if (store.metadataFetchCount > 0) msg += ` - ${store.metadataFetchCount} metadata lookups`
      toast.success('Import complete', msg)
    }

    if (errors.length > 0) {
      toast.error(
        'Import errors',
        errors.length === 1
          ? errors[0]
          : `${errors.length} items failed. First error: ${errors[0]}`,
      )
    }

    if (warnings.length > 0) {
      toast.warning('Import completed with warnings', warnings.join('\n'))
    }
  } finally {
    isImporting.value = false
    importingCount.value = 0
  }
}
</script>

<style scoped>
.import-footer {
  position: sticky;
  bottom: 0;
  background: #1a1a1a;
  border-top: 1px solid #333;
  padding: 0.75rem 1.5rem;
  display: flex;
  align-items: center;
  gap: 1rem;
  z-index: 10;
}

.footer-left {
  display: flex;
  align-items: center;
  gap: 1rem;
  flex: 1;
  flex-wrap: wrap;
}

.footer-label {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.82rem;
  color: #aaa;
  white-space: nowrap;
}

.footer-to {
  color: #888;
}

.mode-select {
  background: #2a2a2a;
  border: 1px solid #444;
  border-radius: 4px;
  color: #e0e0e0;
  font-size: 0.82rem;
  padding: 0.4rem 0.6rem;
  height: var(--control-height, 40px);
  box-sizing: border-box;
  cursor: pointer;
}

.mode-select:disabled {
  cursor: not-allowed;
  opacity: 0.65;
}

.destination-select {
  font-family: monospace;
  font-size: 0.78rem;
  max-width: 280px;
}

.rate-limit-warning {
  display: flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.78rem;
  color: #f59e0b;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.3);
  border-radius: 4px;
  padding: 0.2rem 0.5rem;
}

.move-policy-warning {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  max-width: 620px;
  color: #fbbf24;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.35);
  border-radius: 4px;
  padding: 0.35rem 0.55rem;
  font-size: 0.78rem;
  white-space: normal;
}

.footer-center {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  color: #888;
  font-size: 0.82rem;
}

.processing-label {
  color: #aaa;
  white-space: nowrap;
}

.footer-right {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.selected-label {
  font-size: 0.82rem;
  color: #888;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .import-footer {
    flex-direction: column;
    align-items: stretch;
    gap: 0.5rem;
    padding: 0.75rem 1rem;
  }

  .footer-left,
  .footer-center,
  .footer-right {
    width: 100%;
    justify-content: flex-start;
  }

  .destination-select {
    max-width: 100%;
    flex: 1;
  }
}
</style>
