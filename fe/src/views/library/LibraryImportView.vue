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
  <div class="library-import-view">
    <div class="page-header">
      <h1>Library Import</h1>
      <p class="page-subtitle">
        Scan a root folder for audio files not in your library, match them to audiobooks, and import
        them.
      </p>
    </div>

    <!-- The form: which folder to scan, and the scan running or last run -->
    <!-- data-scan-*: the current scan, for tests to follow it -->
    <section
      class="scan-section"
      :data-scan-id="store.scanTask?.jobExternalId"
      :data-scan-status="store.scanTask?.status"
    >
      <LibraryImportScanForm
        v-model="selectedFolderId"
        :cancel-blocked-reason="cancelScanBlockedReason"
        @folder-change="onFolderChange"
        @choose-folder="openAddRootFolder"
        @scan="startScan"
        @cancel="requestCancelScan"
      />

      <LibraryImportScanHistory
        :scans="recentScans"
        :jobs="jobsStore.libraryImportJobs"
        :folder-name="scanTaskFolderName"
      />
    </section>

    <!-- The address asked for a root folder that no longer exists: say so above whatever the
         default folder shows, saved results included -->
    <div
      v-if="requestedFolderMissing"
      class="scan-warnings"
      role="alert"
      data-testid="requested-folder-missing"
    >
      <div class="scan-warning">
        <PhWarning :size="14" />
        <span>
          <strong>This root folder no longer exists.</strong> The link asked for a root folder that
          isn't in Settings &gt; Root Folders any more. The default folder is selected instead:
          click <strong>Scan</strong> to scan it, or pick another folder.
        </span>
      </div>
    </div>

    <!-- The results, under the form: always those of the folder named in their heading -->
    <section v-if="store.rootFolderId !== null" class="results-panel">
      <header class="results-header" data-testid="results-header">
        <h2>Results for {{ folderName(store.rootFolderId) }}</h2>
        <span class="results-path">{{ folderPath(store.rootFolderId) }}</span>
        <!-- Its latest scan failed or was canceled: the panel below hides the rows, so they are
             neither counted nor dated here -->
        <span v-if="folderScanNotice" class="scan-meta" data-testid="scan-notice">
          {{ folderScanNotice }}
        </span>
        <span v-else-if="unfinishedScan" class="scan-meta">
          Scan {{ unfinishedScan.status === 'canceled' ? 'canceled' : 'failed' }}
          {{ timeAgo(unfinishedScan.finishedAt ?? unfinishedScan.startedAt) }}
        </span>
        <span v-else-if="store.lastScannedAt" class="scan-meta">
          Last scanned {{ timeAgo(store.lastScannedAt) }}
          <span v-if="store.itemList.length > 0"> · {{ store.itemList.length }} unmatched</span>
        </span>
      </header>

      <div
        v-if="store.scanWarnings.length > 0 && !unfinishedScan"
        class="scan-warnings"
        role="status"
      >
        <div v-for="warning in store.scanWarnings" :key="warning" class="scan-warning">
          <PhWarning :size="14" />
          <span>{{ warning }}</span>
        </div>
      </div>

      <!-- What the area waits for or was answered with (a scan running, a change another browser or the
           server made): its content greyed out under a wheel, then a line while the new content comes out
           of the grey -->
      <ResultsReveal
        backdrop
        :pending="store.resultsReveal.pending"
        :pending-text="store.resultsReveal.pendingText"
        :revealing="store.resultsReveal.revealing"
        :reveal-text="store.resultsReveal.revealText"
        :reveal-tone="store.resultsReveal.revealTone"
        :hold-ms="store.resultsReveal.holdMs"
      >
        <!-- The folder's latest scan failed or was canceled: why, in place of older results -->
        <LibraryImportScanError
          v-if="unfinishedScan"
          :task="unfinishedScan"
          class="results-reveal-target"
        />

        <!-- The folder's results are on their way: an empty room for the wheel, no state of the folder yet -->
        <div v-else-if="!content" class="results-room" data-testid="results-room" />

        <!-- The folder has no rows to show: why (its results are gone, no scan yet, nothing unmatched) -->
        <LibraryImportResultsState
          v-else-if="
            content?.kind === 'gone' || content?.kind === 'none' || content?.kind === 'empty'
          "
          :kind="content.kind"
          class="results-reveal-target"
        />

        <div v-else-if="content?.kind === 'rows'" class="results-section results-reveal-target">
          <LibraryImportTable :columns="columns" />
        </div>
      </ResultsReveal>
    </section>

    <LibraryImportFooter
      v-if="rootFoldersStore.folders.length > 0"
      :folders="rootFoldersStore.folders"
      :source-folder="selectedSourceFolder"
      :unfinished-scan="
        unfinishedScan?.status === 'canceled' ? 'canceled' : unfinishedScan ? 'failed' : null
      "
    />

    <!-- Scan while a scan runs: one at a time, nothing starts; that scan, to follow or leave -->
    <LibraryImportScanRunningModal
      v-if="store.scanTask && store.scanTask.jobExternalId === scanRunningShownFor"
      :scan-task="store.scanTask"
      :folder-name="scanTaskFolderName(store.scanTask)"
      :folder-path="store.scanTask.folderPath ?? folderPath(store.scanTask.rootFolderId)"
      @follow="followRunningScan"
      @close="scanRunningShownFor = null"
    />

    <!-- This browser's scan waits for the user (it is queued behind another job): asked on any folder -->
    <LibraryImportWaitingPrompt @decided="followRunningScan" />

    <!-- Cancel of a scan another browser started: asked first -->
    <LibraryImportCancelJoinedModal
      v-if="store.scanTask && store.scanTask.jobExternalId === cancelJoinedAskedFor"
      @confirm="confirmCancelJoined"
      @close="cancelJoinedAskedFor = null"
    />
  </div>

  <RootFolderFormModal
    v-if="addRootFolder"
    @saved="refreshRootFolders"
    @close="closeAddRootFolder"
  />
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { PhWarning } from '@phosphor-icons/vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import ResultsReveal from '@/components/ui/ResultsReveal.vue'
import { useLibraryImportScanControls } from '@/composables/useLibraryImportScanControls'
import { useJobsStore } from '@/stores/jobs'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import LibraryImportResultsState from '@/components/domain/audiobook/LibraryImportResultsState.vue'
import LibraryImportScanForm from '@/components/domain/audiobook/LibraryImportScanForm.vue'
import LibraryImportTable from '@/components/domain/audiobook/LibraryImportTable.vue'
import LibraryImportFooter from '@/components/domain/audiobook/LibraryImportFooter.vue'
import LibraryImportScanRunningModal from '@/components/domain/audiobook/LibraryImportScanRunningModal.vue'
import LibraryImportCancelJoinedModal from '@/components/domain/audiobook/LibraryImportCancelJoinedModal.vue'
import LibraryImportWaitingPrompt from '@/components/domain/audiobook/LibraryImportWaitingPrompt.vue'
import LibraryImportScanHistory from '@/components/domain/audiobook/LibraryImportScanHistory.vue'
import LibraryImportScanError from '@/components/domain/audiobook/LibraryImportScanError.vue'
import { useLibraryImportColumns } from '@/composables/useLibraryImportColumns'
import RootFolderFormModal from '@/components/settings/RootFolderFormModal.vue'
import type { RootFolder } from '@/types'
import { sessionScansNewestFirst } from '@/utils/libraryImportScanTask'

const store = useLibraryImportStore()
const jobsStore = useJobsStore()
// The address named a root folder that doesn't exist (any more)
const requestedFolderMissing = ref(false)
const rootFoldersStore = useRootFoldersStore()
const configStore = useConfigurationStore()

const columns = useLibraryImportColumns()

const selectedFolderId = ref<number | null>(null)
const selectedSourceFolder = computed(() =>
  rootFoldersStore.folders.find((folder) => folder.id === selectedFolderId.value),
)
const addRootFolder = ref<boolean>(false)

// Set once the page has its folder list and has read the address: until then, an address change is
// left to the mount (which reads the address as it is by then), and a restored scan goes by its
// saved folder name
const folderListReady = ref(false)

const {
  readAddressRequest,
  showFolderInAddress,
  folderScanNotice,
  cancelScanBlockedReason,
  scanRunningShownFor,
  startScan,
  scanFolder,
  followRunningScan,
  cancelJoinedAskedFor,
  requestCancelScan,
  confirmCancelJoined,
} = useLibraryImportScanControls({ selectedFolderId, requestedFolderMissing, folderListReady })

// Set when the page is left, so its opening (which awaits) stops there
let pageLeft = false

onMounted(async () => {
  // What it shows is seen from now on: a newer scan's results are played to the user
  store.setPageShown(true)
  if (rootFoldersStore.folders.length === 0) await rootFoldersStore.load()
  if (pageLeft) return
  await configStore.loadApplicationSettings()
  // Left while it was opening: the store and the address belong to the next page by then
  if (pageLeft) return
  columns.loadColumnWidths()

  // The server's scans, fetched before anything reads the scan: a tab opened while another folder is
  // scanned would otherwise find none, and open on the default folder or start a second scan
  await store.scansSynced()
  if (pageLeft) return

  // A folder asked for in the address ("Scan for unmatched files" in Settings > Root Folders, a
  // job's link), else the default one
  const { requestedFolder, missing, scanRequested } = readAddressRequest()
  folderListReady.value = true
  requestedFolderMissing.value = missing

  if (scanRequested && requestedFolder) {
    // The requested folder itself, whatever the list shows by then
    await scanFolder(requestedFolder.id)
    return
  }

  // Back on the page: the folder it showed when it was left (the one picked last, or being
  // matched), as it was
  const shownFolderId = store.rootFolderId
  if (
    !requestedFolder &&
    shownFolderId !== null &&
    rootFoldersStore.folders.some((f) => f.id === shownFolderId)
  ) {
    selectedFolderId.value = shownFolderId
    return
  }

  const task = store.scanTask
  if (
    !requestedFolder &&
    task &&
    rootFoldersStore.folders.some((f) => f.id === task.rootFolderId)
  ) {
    // No folder shown yet (after a reload): the folder of the session's latest scan
    selectedFolderId.value = task.rootFolderId
    await store.initFromRootFolder(task.rootFolderId)
    return
  }

  const folder =
    requestedFolder ?? rootFoldersStore.defaultFolder ?? rootFoldersStore.folders[0] ?? null
  if (folder) {
    selectedFolderId.value = folder.id
    await store.initFromRootFolder(folder.id)
  }
})

onBeforeUnmount(() => {
  pageLeft = true
  store.setPageShown(false)
  columns.stopResize()
})

async function onFolderChange() {
  requestedFolderMissing.value = false
  // Browsing another folder doesn't touch the scan running: its results stay with its folder
  if (!selectedFolderId.value) return
  showFolderInAddress(selectedFolderId.value)
  await store.initFromRootFolder(selectedFolderId.value)
}

// The session's scans, newest started first, whichever browser ran them
const recentScans = computed(() => sessionScansNewestFirst(store.scanTask, store.scanHistory))

// What the area has under its wheel while a scan runs: the area as it was, greyed out
const content = computed(() => store.resultsContent)

// The scan behind the content when it shows how a scan ended without results: failed, or canceled.
// The header and the footer follow it, as they must say what the body shows (under the wheel it is
// still that failure panel), not what the live area will show
const unfinishedScan = computed(() =>
  content.value?.kind === 'failed' || content.value?.kind === 'canceled'
    ? (recentScans.value.find((scan) => scan.jobExternalId === content.value?.scanId) ?? null)
    : null,
)

function folderName(folderId: number | null): string {
  const folder = rootFoldersStore.folders.find((f) => f.id === folderId)
  return folder ? folder.name || folder.path : 'a removed folder'
}

// A scan restored before the folder list has arrived goes by the name it was started with
function scanTaskFolderName(scanTask: { rootFolderId: number; folderName: string | null }): string {
  if (!folderListReady.value && scanTask.folderName) {
    const folder = rootFoldersStore.folders.find((f) => f.id === scanTask.rootFolderId)
    if (!folder) return scanTask.folderName
  }
  return folderName(scanTask.rootFolderId)
}

function folderPath(folderId: number | null): string {
  return rootFoldersStore.folders.find((f) => f.id === folderId)?.path ?? ''
}

function timeAgo(isoString: string): string {
  const diff = Date.now() - new Date(isoString).getTime()
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

function openAddRootFolder() {
  addRootFolder.value = true
}

function closeAddRootFolder() {
  addRootFolder.value = false
}

async function refreshRootFolders(newFolder: RootFolder) {
  closeAddRootFolder()

  await rootFoldersStore.load()

  if (newFolder) {
    selectedFolderId.value = newFolder.id
    showFolderInAddress(newFolder.id)
    await store.initFromRootFolder(newFolder.id)
  }
}
</script>

<style scoped>
.library-import-view {
  padding: 1.5rem;
  padding-bottom: 5rem;
}

.page-header {
  margin-bottom: 1.5rem;
}

.page-header h1 {
  margin: 0 0 0.25rem;
  color: white;
  font-size: 1.75rem;
}

.page-subtitle {
  color: #888;
  font-size: 0.875rem;
  margin: 0;
}

.scan-section {
  margin-bottom: 1.5rem;
  padding: 1.25rem;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  background: linear-gradient(135deg, rgba(42, 42, 42, 0.95) 0%, rgba(35, 35, 35, 0.95) 100%);
}

.results-header {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 0.35rem 0.75rem;
  margin-bottom: 1rem;
}

.results-header h2 {
  margin: 0;
  color: white;
  font-size: 1.25rem;
  font-weight: 500;
}

.results-path {
  color: #888;
  font-family: monospace;
  font-size: 0.8rem;
  overflow-wrap: anywhere;
}

.scan-meta {
  font-size: 0.8rem;
  color: #666;
}

.scan-warnings {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin: 0.75rem 0;
}

.scan-warning {
  display: flex;
  align-items: flex-start;
  gap: 0.35rem;
  font-size: 0.85rem;
  color: #f59e0b;
}

.results-panel {
  position: relative;
}

.results-room {
  min-height: 12rem;
}

.results-section {
  display: flex;
  flex-direction: column;
  gap: 0.85rem;
}

@media (max-width: 720px) {
  .library-import-view {
    padding: 1rem;
    padding-bottom: 6rem;
  }
}
</style>
