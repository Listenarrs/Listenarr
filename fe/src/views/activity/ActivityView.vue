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
  <ListPage
    v-model:filter="filterText"
    class="activity-view"
    title="Activity"
    :icon="PhActivity"
    filter-placeholder="Filter activity..."
    filter-label="Filter activity"
  >
    <template #actions>
      <button class="btn btn-secondary" @click="refreshQueue" :disabled="loading">
        <component :is="loading ? PhSpinner : PhArrowClockwise" />
        Refresh
      </button>
    </template>

    <div v-if="queueHealthClients.length > 0" class="queue-health-banner">
      <PhWarningCircle />
      <div class="queue-health-copy">
        <strong>{{ queueHealthTitle }}</strong>
        <span>{{ queueHealthMessage }}</span>
      </div>
    </div>

    <!-- Only the rows in view are rendered on desktop -->
    <DataGrid
      v-if="filteredQueue.length > 0"
      :columns="columns"
      :rows="filteredQueue"
      :row-key="(queueItem: QueueItem) => queueItem.id"
      class-prefix="queue"
      label="Download queue"
      :virtual="{ rowHeight: QUEUE_ROW_HEIGHT_PX }"
      :row-memo="
        (queueItem: QueueItem) => [
          queueItem.id,
          queueItem.status,
          queueItem.progress,
          queueItem.eta,
          queueItem.downloadSpeed,
          queueItem.downloadClient,
          queueItem.isStaleSnapshot,
          queueItem.snapshotAgeSeconds,
          queueItem.snapshotFailureReason,
          queueItem.canRemove,
        ]
      "
    >
      <template #cell-title="{ row: queueItem }">
        <div class="title-cell">
          <RouterLink
            v-if="queueItem.audiobookId"
            :to="`/audiobooks/${queueItem.audiobookId}`"
            class="title-link"
            >{{ getDisplayTitle(queueItem) }}</RouterLink
          >
          <span v-else class="title-text">{{ getDisplayTitle(queueItem) }}</span>
        </div>
      </template>
      <template #cell-quality="{ row: queueItem }">
        <span v-if="queueItem.quality && queueItem.quality !== '*'" class="quality-tag">{{
          queueItem.quality
        }}</span>
        <span v-else class="muted">-</span>
      </template>
      <template #cell-language="{ row: queueItem }">
        <span v-if="queueItem.language" class="language-text">{{ queueItem.language }}</span>
        <span v-else class="muted">-</span>
      </template>
      <template #cell-progress="{ row: queueItem }">
        <div class="progress-cell">
          <ProgressBar
            :value="queueItem.progress"
            :downloaded="queueItem.downloaded"
            :total="queueItem.size"
            :showPercentage="queueItem.downloadClientType === 'move'"
            variant="activity"
            height="small"
            :animating="queueItem.status === 'downloading' || queueItem.status === 'moving'"
          />
        </div>
      </template>
      <template #cell-eta="{ row: queueItem }">
        <span v-if="queueItem.eta" class="eta-text">{{ formatEta(queueItem.eta) }}</span>
        <span v-else class="muted">-</span>
      </template>
      <template #cell-status="{ row: queueItem }">
        <GridStatusBadge :status="queueItem.status" :label="formatStatus(queueItem.status)" />
        <span
          v-if="queueItem.isStaleSnapshot"
          class="stale-badge"
          :title="getSnapshotStatusTitle(queueItem)"
        >
          Cached
        </span>
      </template>
      <template #cell-actions="{ row: queueItem }">
        <button
          v-if="queueItem.canRemove"
          class="btn-icon btn-danger-icon"
          @click="removeFromQueue(queueItem)"
          title="Remove from Queue"
        >
          <PhX />
        </button>
      </template>
    </DataGrid>

    <EmptyState
      v-else-if="!loading"
      :title="filterText ? 'No Matching Downloads' : 'No Active Downloads'"
      :message="
        filterText
          ? 'No downloads match your filter.'
          : 'Downloads will appear here when you send items to your download clients.'
      "
    >
      <template #icon>
        <PhQueue :size="48" />
      </template>
    </EmptyState>

    <LoadingState v-if="loading && queue.length === 0" message="Loading queue..." />

    <RemoveFromQueueModal
      :visible="showRemoveModal"
      :queue-item="itemToRemove"
      :title="itemToRemove ? getDisplayTitle(itemToRemove) : ''"
      :client-has-queue-entry="clientHasQueueEntry"
      :removing="removing"
      @confirm="confirmRemove"
      @cancel="showRemoveModal = false"
    />
  </ListPage>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, unref } from 'vue'
import {
  PhActivity,
  PhSpinner,
  PhArrowClockwise,
  PhX,
  PhQueue,
  PhWarningCircle,
} from '@phosphor-icons/vue'
import { useToast } from '@/services/toastService'
import { errorTracking } from '@/services/errorTracking'
import { apiService } from '@/services/api'
import { signalRService } from '@/services/signalr'
import { useDownloadsStore } from '@/stores/downloads'
import { useMoveJobsStore, type TrackedMoveJob } from '@/stores/moveJobs'
import { useLibraryStore } from '@/stores/library'
import { EmptyState, LoadingState, ProgressBar } from '@/components/base'
import { useConfigurationStore } from '@/stores/configuration'
import type { QueueClientStatus, QueueItem, QueueUpdatePayload, Download } from '@/types'
import { normalizeQueueSnapshot } from '@/utils/queueSnapshot'
import ListPage from '@/components/ui/list-page/ListPage.vue'
import DataGrid, { type DataGridColumn } from '@/components/ui/list-page/DataGrid.vue'
import GridStatusBadge from '@/components/ui/list-page/GridStatusBadge.vue'
import RemoveFromQueueModal from '@/components/domain/activity/RemoveFromQueueModal.vue'

// The height of a queue row on desktop, which virtual scrolling relies on
const QUEUE_ROW_HEIGHT_PX = 37

// Title and status on the first line of the mobile card, progress and the remove button below
const columns: DataGridColumn[] = [
  { key: 'title', label: 'Title', width: 'minmax(0, 3fr)', mobile: { column: '1', row: 1 } },
  { key: 'quality', label: 'Quality', width: 'minmax(0, 1fr)', mobile: 'hidden' },
  { key: 'language', label: 'Language', width: 'minmax(0, 1fr)', mobile: 'hidden' },
  {
    key: 'progress',
    label: 'Progress',
    width: 'minmax(0, 2fr)',
    overflow: 'visible',
    mobile: { column: '1', row: 2 },
  },
  { key: 'eta', label: 'ETA', width: 'minmax(0, 1fr)', mobile: 'hidden' },
  {
    key: 'status',
    label: 'Status',
    width: 'minmax(0, 1fr)',
    mobile: { column: '2', row: 1, align: 'end' },
  },
  {
    key: 'actions',
    label: '',
    width: '40px',
    align: 'center',
    mobile: { column: '2', row: 2, align: 'end' },
  },
]

const downloadsStore = useDownloadsStore()
const moveJobsStore = useMoveJobsStore()
const libraryStore = useLibraryStore()
const configStore = useConfigurationStore()

const filterText = ref('')
const queue = ref<QueueItem[]>([])
const queueClientStatuses = ref<QueueClientStatus[]>([])
const loading = ref(false)
const showRemoveModal = ref(false)
const clientHasQueueEntry = ref<boolean | null>(null)
const itemToRemove = ref<QueueItem | null>(null)
const removing = ref(false)
let unsubscribeQueue: (() => void) | null = null
let queueRefreshInterval: ReturnType<typeof setInterval> | null = null

const applyQueueSnapshot = (payload: QueueUpdatePayload | null | undefined) => {
  const snapshot = normalizeQueueSnapshot(payload)
  queue.value = snapshot.items
  queueClientStatuses.value = snapshot.clients
}

const formatSnapshotAge = (seconds?: number): string => {
  if (!seconds || seconds <= 0) return 'just now'
  if (seconds < 60) return `${seconds}s old`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m old`
  return `${Math.floor(seconds / 3600)}h old`
}

const formatSnapshotReason = (reason?: string): string => {
  if (!reason) return 'client issue'
  if (reason === 'timeout') return 'a timeout'
  if (reason === 'canceled') return 'a canceled request'
  return 'a client error'
}

const getSnapshotStatusTitle = (item: QueueItem): string => {
  if (!item.isStaleSnapshot) return ''

  const parts = ['Showing cached queue data']
  if (item.downloadClient) parts.push(`for ${item.downloadClient}`)
  if (item.snapshotAgeSeconds != null)
    parts.push(`captured ${formatSnapshotAge(item.snapshotAgeSeconds)}`)
  if (item.snapshotFailureReason)
    parts.push(`after ${formatSnapshotReason(item.snapshotFailureReason)}`)
  return parts.join(' ')
}

const queueHealthClients = computed(() => {
  if (queueClientStatuses.value.length > 0) {
    return queueClientStatuses.value
      .filter((client) => client.isStaleSnapshot || client.isUnavailable)
      .map((client) => ({
        id: client.clientId || client.clientName,
        name: client.clientName || 'Download client',
        ageSeconds: client.snapshotAgeSeconds,
        failureReason: client.snapshotFailureReason,
        snapshotState: client.snapshotState,
        isUnavailable: client.isUnavailable,
      }))
  }

  const map = new Map<
    string,
    {
      id: string
      name: string
      ageSeconds?: number
      failureReason?: string
      snapshotState?: string
      isUnavailable?: boolean
    }
  >()

  queue.value.forEach((item) => {
    if (!item.isStaleSnapshot) return

    const key = item.downloadClientId || item.downloadClient || item.id
    if (!map.has(key)) {
      map.set(key, {
        id: key,
        name: item.downloadClient || 'Download client',
        ageSeconds: item.snapshotAgeSeconds,
        failureReason: item.snapshotFailureReason,
        snapshotState: item.snapshotState,
        isUnavailable: false,
      })
    }
  })

  return Array.from(map.values())
})

const queueHealthTitle = computed(() => {
  return queueHealthClients.value.some((client) => client.isUnavailable)
    ? 'Some queue data is unavailable'
    : 'Using cached queue data'
})

const queueHealthMessage = computed(() => {
  return queueHealthClients.value
    .map((client) => {
      const parts = [client.name]
      if (client.isUnavailable) {
        parts.push('unavailable')
      } else if (client.snapshotState === 'cached') {
        parts.push('using cached data')
      }
      if (client.ageSeconds != null) parts.push(formatSnapshotAge(client.ageSeconds))
      if (client.failureReason) parts.push(`after ${formatSnapshotReason(client.failureReason)}`)
      return parts.join(' ')
    })
    .join(', ')
})

// Convert Download to QueueItem format for unified display
const convertDownloadToQueueItem = (download: Download): QueueItem => {
  const statusMap: Record<string, string> = {
    Queued: 'queued',
    Downloading: 'downloading',
    Paused: 'paused',
    Processing: 'processing',
    Completed: 'completed',
    Ready: 'completed',
    ImportPending: 'importpending',
    ImportBlocked: 'importblocked',
    Moved: 'imported',
    Failed: 'failed',
  }
  const status = statusMap[download.status] ?? 'downloading'

  const clientName = (download as unknown as Record<string, unknown>)['downloadClientName'] as
    | string
    | undefined
  return {
    id: download.id,
    title: download.title,
    audiobookId: download.audiobookId,
    status: status,
    progress: download.progress,
    size: download.totalSize,
    downloaded: download.downloadedSize,
    downloadSpeed: 0,
    eta: undefined,
    quality: '',
    downloadClient: clientName ?? download.downloadClientId ?? 'Unknown Client',
    downloadClientId: download.downloadClientId,
    downloadClientType:
      (download.downloadClientId || '').toString().toUpperCase() === 'DDL' ? 'DDL' : 'external',
    addedAt: download.startedAt,
    canPause: false,
    canRemove: true,
  }
}

const convertMoveJobToQueueItem = (job: TrackedMoveJob): QueueItem => ({
  id: `move:${job.jobId}`,
  title: 'Library move',
  audiobookId: job.audiobookId,
  status: job.status === 'Queued' || job.status === 'RetryScheduled' ? 'queued' : 'moving',
  progress: job.progress,
  size: 0,
  downloaded: 0,
  downloadSpeed: 0,
  eta: undefined,
  quality: '',
  downloadClient: job.phase ? `Library move · ${job.phase}` : 'Library move',
  downloadClientId: 'LISTENARR_MOVE',
  downloadClientType: 'move',
  addedAt: '',
  errorMessage: job.error,
  canPause: false,
  canRemove: false,
})

// Read user preference from configuration store
const showCompletedExternalDownloads = computed(
  () => configStore.applicationSettings?.showCompletedExternalDownloads ?? false,
)

// All activity items — unified list of queue + downloads
const isDirectDownload = (downloadClientId?: string): boolean =>
  (downloadClientId || '').toString().toUpperCase() === 'DDL'

const allActivityItems = computed(() => {
  const queueItems = [...queue.value]
  const trackedQueueIds = new Set(queueItems.map((item) => item.id))

  const activeDownloadsList = unref(downloadsStore.activeDownloads || [])
  const failedDownloadsList = unref(downloadsStore.failedDownloads || [])

  const ddlDownloadItems = activeDownloadsList
    .filter((d) => isDirectDownload(d.downloadClientId))
    .filter((d) => !trackedQueueIds.has(d.id))
    .map(convertDownloadToQueueItem)

  const failedDDLItems = failedDownloadsList
    .filter((d) => isDirectDownload(d.downloadClientId))
    .filter((d) => !trackedQueueIds.has(d.id))
    .map(convertDownloadToQueueItem)

  const externalActiveDownloads = activeDownloadsList
    .filter((d) => d.downloadClientId && !isDirectDownload(d.downloadClientId))
    .filter((d) => !trackedQueueIds.has(d.id))
    .map(convertDownloadToQueueItem)

  let combined = [...queueItems, ...ddlDownloadItems, ...failedDDLItems, ...externalActiveDownloads]

  if (showCompletedExternalDownloads.value) {
    const completedExternal = (downloadsStore.completedDownloads || [])
      .filter(
        (d) => d.downloadClientId && (d.downloadClientId || '').toString().toUpperCase() !== 'DDL',
      )
      .map(convertDownloadToQueueItem)

    const map = new Map<string, QueueItem>()
    for (const it of combined) map.set(it.id, it)
    for (const it of completedExternal) {
      if (!map.has(it.id)) map.set(it.id, it)
    }

    combined = Array.from(map.values())
  } else {
    combined = combined.filter((it) => {
      if (
        (it.downloadClientType || '').toString().toLowerCase() !== 'ddl' &&
        it.status === 'completed'
      )
        return false
      return true
    })
  }

  // Also include completed external downloads from the downloads store
  // so completed items are visible in the unified table
  const completedExternal = (downloadsStore.completedDownloads || [])
    .filter(
      (d) => d.downloadClientId && (d.downloadClientId || '').toString().toUpperCase() !== 'DDL',
    )
    .map(convertDownloadToQueueItem)

  const failedFromDownloads = (downloadsStore.failedDownloads || []).map(convertDownloadToQueueItem)

  const finalMap = new Map<string, QueueItem>()
  // Library moves in progress, listed with the downloads
  for (const job of moveJobsStore.trackedJobs) {
    if (
      job.status !== 'Completed' &&
      job.status !== 'Failed' &&
      job.status !== 'NeedsAttention' &&
      job.status !== 'Superseded'
    ) {
      const item = convertMoveJobToQueueItem(job)
      finalMap.set(item.id, item)
    }
  }
  for (const it of combined) finalMap.set(it.id, it)
  for (const it of completedExternal) if (!finalMap.has(it.id)) finalMap.set(it.id, it)
  for (const it of failedFromDownloads) if (!finalMap.has(it.id)) finalMap.set(it.id, it)

  // An unavailable client's rows stay hidden until its next live poll, even
  // when the downloads store still holds them. The queue health warning names it.
  const unavailableClientIds = new Set(
    queueClientStatuses.value
      .filter((client) => client.isUnavailable)
      .map((client) => (client.clientId || '').toLowerCase()),
  )

  return Array.from(finalMap.values()).filter(
    (item) => !unavailableClientIds.has((item.downloadClientId || '').toLowerCase()),
  )
})

// Build a lookup map from audiobook ID -> title for resolving friendly names
const audiobookTitleMap = computed(() => {
  const map = new Map<number, string>()
  for (const ab of libraryStore.audiobooks) {
    if (ab.id && ab.title) map.set(ab.id, ab.title)
  }
  return map
})

const getDisplayTitle = (item: QueueItem): string => {
  if (item.audiobookId) {
    const abTitle = audiobookTitleMap.value.get(item.audiobookId)
    if (abTitle) return abTitle
  }
  return item.title
}

// Filter by text search across title, client, status
const filteredQueue = computed(() => {
  const text = filterText.value.trim().toLowerCase()
  if (!text) return allActivityItems.value

  return allActivityItems.value.filter((item) => {
    const displayTitle = getDisplayTitle(item)
    return (
      (displayTitle && displayTitle.toLowerCase().includes(text)) ||
      (item.title && item.title.toLowerCase().includes(text)) ||
      (item.downloadClient && item.downloadClient.toLowerCase().includes(text)) ||
      (item.status && item.status.toLowerCase().includes(text)) ||
      (item.quality && item.quality.toLowerCase().includes(text))
    )
  })
})

const refreshQueue = async () => {
  loading.value = true
  try {
    const [queueSnapshot] = await Promise.all([
      apiService.getQueue(),
      downloadsStore.loadDownloads(),
    ])
    applyQueueSnapshot(queueSnapshot)
  } catch (err) {
    errorTracking.captureException(err as Error, {
      component: 'ActivityView',
      operation: 'refreshQueue',
    })
  } finally {
    loading.value = false
  }
}

const removeFromQueue = async (item: QueueItem) => {
  itemToRemove.value = item

  if (
    (item.downloadClientId || '').toString().toUpperCase() === 'DDL' ||
    (item.downloadClientType || '').toString().toUpperCase() === 'DDL'
  ) {
    clientHasQueueEntry.value = true
    showRemoveModal.value = true
    return
  }

  const found = queue.value.some((q) => q.id === item.id)
  clientHasQueueEntry.value = found
  showRemoveModal.value = true
}

const confirmRemove = async () => {
  if (!itemToRemove.value) return

  removing.value = true
  try {
    if (
      (itemToRemove.value.downloadClientId || '').toString().toUpperCase() === 'DDL' ||
      (itemToRemove.value.downloadClientType || '').toString().toUpperCase() === 'DDL'
    ) {
      await apiService.cancelDownload(itemToRemove.value.id)
      await downloadsStore.loadDownloads()
    } else {
      if (clientHasQueueEntry.value === false) {
        await apiService.cancelDownload(itemToRemove.value.id)
        await downloadsStore.loadDownloads()
      } else {
        await apiService.removeFromQueue(itemToRemove.value.id, itemToRemove.value.downloadClientId)
        await refreshQueue()
      }
    }

    showRemoveModal.value = false
    itemToRemove.value = null
    clientHasQueueEntry.value = null
  } catch (err) {
    errorTracking.captureException(err as Error, {
      component: 'ActivityView',
      operation: 'removeFromQueue',
    })
    const toast = useToast()
    toast.error('Remove failed', (err as Error).message)
  } finally {
    removing.value = false
  }
}

const formatStatus = (status: string): string => {
  const labels: Record<string, string> = {
    downloading: 'Downloading',
    queued: 'Queued',
    paused: 'Paused',
    completed: 'Completed',
    failed: 'Failed',
    processing: 'Processing',
    moving: 'Moving',
    importpending: 'Importing',
    importblocked: 'Import Blocked',
    imported: 'Imported',
  }
  return labels[status] ?? status.charAt(0).toUpperCase() + status.slice(1)
}

const formatEta = (seconds: number): string => {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
  return `${Math.floor(seconds / 86400)}d`
}

// Subscribe to SignalR for real-time updates
onMounted(async () => {
  moveJobsStore.start()
  await downloadsStore.loadDownloads()
  await configStore.loadApplicationSettings()

  unsubscribeQueue = signalRService.onQueueUpdate((updatedQueue) => {
    applyQueueSnapshot(updatedQueue)
  })

  await refreshQueue()

  queueRefreshInterval = setInterval(async () => {
    try {
      await refreshQueue()
    } catch (err) {
      errorTracking.captureException(err as Error, {
        component: 'ActivityView',
        operation: 'queueRefreshInterval',
      })
    }
  }, 30000)
})

onUnmounted(() => {
  if (unsubscribeQueue) {
    unsubscribeQueue()
  }

  if (queueRefreshInterval) {
    clearInterval(queueRefreshInterval)
    queueRefreshInterval = null
  }
})
</script>

<style scoped>
/* Queue health banner */
.queue-health-banner {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.9rem 1rem;
  margin-bottom: 1rem;
  border: 1px solid rgba(217, 119, 6, 0.28);
  background: rgba(245, 158, 11, 0.12);
  color: var(--color-text, #1f2937);
  border-radius: 0.85rem;
}

.queue-health-copy {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.queue-health-copy strong {
  font-size: 0.95rem;
}

.queue-health-copy span {
  font-size: 0.88rem;
  opacity: 0.86;
}

.quality-tag {
  flex-shrink: 0;
  font-size: 0.7rem;
  padding: 0.1rem 0.4rem;
  border-radius: 4px;
  background: rgba(81, 207, 102, 0.12);
  color: #51cf66;
  font-weight: 500;
}

.language-text {
  color: #adb5bd;
  font-size: 0.8rem;
}

.eta-text {
  color: #ffd43b;
  font-size: 0.8rem;
}

.stale-badge {
  display: inline-block;
  margin-left: 0.35rem;
  padding: 0.1rem 0.35rem;
  border-radius: 4px;
  background: rgba(245, 158, 11, 0.16);
  color: #b45309;
  font-size: 0.65rem;
  font-weight: 600;
}
</style>
