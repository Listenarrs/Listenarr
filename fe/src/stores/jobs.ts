/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useLibraryImportStore, type LibraryImportScanTask } from '@/stores/libraryImport'
import { useMoveJobsStore } from '@/stores/moveJobs'
import { useScanNotificationsStore } from '@/stores/scanNotifications'
import { useLibraryDeleteOperationsStore } from '@/stores/libraryDeleteOperations'
import { useLibraryStore } from '@/stores/library'

export type JobKind = 'library-import-scan' | 'move' | 'folder-scan' | 'delete'

const LIBRARY_IMPORT_SCAN_JOB_PREFIX = 'library-import-scan-'

// The job entry of a Library Import scan, named by the scan's job external id
export function libraryImportScanJobEntryId(jobExternalId: string): string {
  return `${LIBRARY_IMPORT_SCAN_JOB_PREFIX}${jobExternalId}`
}

function jobExternalIdOfEntry(jobEntryId: string): string {
  return jobEntryId.slice(LIBRARY_IMPORT_SCAN_JOB_PREFIX.length)
}
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled'

// One background job, whatever store it comes from: what the Jobs menu and the Jobs page show
export interface JobEntry {
  id: string
  kind: JobKind
  title: string
  // What the job works on: "Scan root dir: /media/audiobooks"
  description: string
  message: string
  status: JobStatus
  // Queued or running: shown with a spinner (or its progress), can't be dismissed
  active: boolean
  // A percentage, for the jobs that know one (moves, bulk deletes)
  progress?: number
  startedAt?: string
  finishedAt?: string
  // The page the job was started from (none for a stale job)
  to?: RouteLocationRaw
  cancelable: boolean
  // Replaced by a more recent job on the same target, or its results lost: its results are no
  // longer the ones shown
  stale: boolean
  // Stale because the server lost its results (it restarted, or they expired): known when the
  // session comes back, so not news for the job notifications
  resultsLost?: boolean
  // Deleted from the job log: stale, left out of the Jobs page and the job notifications, kept for
  // the Library Import scan history
  deleted?: boolean
  // The Action column's button, for the jobs that have results to show
  action?: JobAction
  icon: string
}

export interface JobAction {
  label: 'Follow job progress' | 'See job results'
  to?: RouteLocationRaw
  // Why the button is disabled
  disabledReason?: string
}

// The jobs dismissed from the job notifications (the header's cog): they stay in the job log
const HIDDEN_NOTIFICATIONS_SESSION_KEY = 'listenarr.jobs.notifications.hidden'

const STALE_SCAN_REASON =
  'Stale result: this scan was replaced by a more recent scan of the same folder'
const DELETED_REASON = 'Deleted from the job log'
const RESULTS_GONE_REASON =
  'Stale result: the server no longer has the results of this scan (it restarted, or they expired)'

// The background jobs of the session: the Library Import scan, moves, folder scans and deletes.
// The jobs stay in their own stores; this one only lists them and routes dismiss, clear and cancel.
export const useJobsStore = defineStore('jobs', () => {
  const libraryImportStore = useLibraryImportStore()
  const moveJobsStore = useMoveJobsStore()
  const scanNotificationsStore = useScanNotificationsStore()
  const deleteOperationsStore = useLibraryDeleteOperationsStore()
  const libraryStore = useLibraryStore()

  function bookTitle(audiobookId?: number | null): string | undefined {
    return audiobookId
      ? libraryStore.audiobooks.find((book) => book.id === audiobookId)?.title
      : undefined
  }

  function bookPage(audiobookId?: number | null): RouteLocationRaw | undefined {
    return audiobookId
      ? { name: 'audiobook-detail', params: { id: String(audiobookId) } }
      : undefined
  }

  // One job per scan of the session, newest first. Only the latest scan of each folder is current:
  // the older ones are stale as soon as a newer one starts there.
  const libraryImportJobs = computed<JobEntry[]>(() => {
    const sessionScanTasks = [
      ...(libraryImportStore.scanTask ? [libraryImportStore.scanTask] : []),
      ...libraryImportStore.scanHistory,
    ]
    const latestByFolder = new Map<number, string>()
    for (const sessionScanTask of sessionScanTasks)
      if (!latestByFolder.has(sessionScanTask.rootFolderId))
        latestByFolder.set(sessionScanTask.rootFolderId, sessionScanTask.jobExternalId)
    return sessionScanTasks.map((sessionScanTask) =>
      libraryImportJob(
        sessionScanTask,
        latestByFolder.get(sessionScanTask.rootFolderId) !== sessionScanTask.jobExternalId,
      ),
    )
  })

  function libraryImportJob(scanTask: LibraryImportScanTask, isReplaced: boolean): JobEntry {
    const deleted = !!scanTask.deleted
    const stale = isReplaced || !!scanTask.resultsGone || deleted
    const folder = scanTask.folderName || 'root folder'
    const active = scanTask.status === 'starting' || scanTask.status === 'running'
    const startedAt = new Date(scanTask.startedAt).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    })
    const shown = active
      ? {
          status: 'running' as const,
          title: `Scanning ${folder} for unmatched files`,
          message: `Library Import · started at ${startedAt}`,
          icon: 'ph ph-folder-open',
        }
      : scanTask.status === 'done'
        ? {
            status: 'done' as const,
            title: `Scan of ${folder} finished`,
            message:
              scanTask.itemCount === 1
                ? '1 unmatched book'
                : `${scanTask.itemCount ?? 0} unmatched books`,
            icon: 'ph ph-check-circle',
          }
        : scanTask.status === 'failed'
          ? {
              status: 'failed' as const,
              title: `Scan of ${folder} failed`,
              message: scanTask.error || 'The scan did not complete',
              icon: 'ph ph-warning',
            }
          : {
              status: 'canceled' as const,
              title: `Scan of ${folder} canceled`,
              message: 'Library Import',
              icon: 'ph ph-prohibit',
            }
    const folderPage: RouteLocationRaw = {
      name: 'library-import',
      query: { rootFolder: String(scanTask.rootFolderId) },
    }
    const noResults =
      scanTask.status === 'failed'
        ? 'This scan has no results: it failed'
        : scanTask.status === 'canceled'
          ? 'This scan has no results: it was canceled'
          : undefined
    // A failed or canceled scan had no results to lose: it says why it has none
    const disabledReason = deleted
      ? DELETED_REASON
      : isReplaced
        ? STALE_SCAN_REASON
        : (noResults ?? (scanTask.resultsGone ? RESULTS_GONE_REASON : undefined))
    return {
      id: libraryImportScanJobEntryId(scanTask.jobExternalId),
      kind: 'library-import-scan',
      ...shown,
      description: `Scan root dir: ${scanTask.folderPath || scanTask.folderName || 'unknown'}`,
      active,
      startedAt: scanTask.startedAt,
      finishedAt: scanTask.finishedAt ?? undefined,
      cancelable: active,
      stale,
      resultsLost: !!scanTask.resultsGone,
      deleted,
      to: stale ? undefined : folderPage,
      action: {
        label: active ? 'Follow job progress' : 'See job results',
        to: disabledReason ? undefined : folderPage,
        disabledReason,
      },
    }
  }

  // A move is tracked while it runs only: its store drops it once it ends
  const moveJobs = computed<JobEntry[]>(() =>
    moveJobsStore.trackedJobs.map((moveJob) => {
      const title = bookTitle(moveJob.audiobookId)
      const target = moveJob.target ? ` to ${moveJob.target}` : ''
      return {
        id: `move-${moveJob.jobId}`,
        kind: 'move',
        title: title ? `Moving ${title}` : 'Moving audiobook',
        description: `Move ${title || 'audiobook'}${target}`,
        message: `${moveJob.phase || 'Preparing move'}${target}`,
        status: moveJob.status === 'Queued' ? 'queued' : 'running',
        active: true,
        progress: moveJob.progress,
        cancelable: false,
        stale: false,
        to: bookPage(moveJob.audiobookId),
        icon: 'ph ph-folder-open',
      }
    }),
  )

  const folderScanJobs = computed<JobEntry[]>(() =>
    scanNotificationsStore.jobs
      .filter((folderScanJob) => folderScanJob.visible && !folderScanJob.dismissed)
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
      .map((folderScanJob) => {
        const status = folderScanJob.status.toLowerCase()
        const subject = bookTitle(folderScanJob.audiobookId) || 'audiobook folder'
        const shown =
          status === 'queued'
            ? {
                status: 'queued' as const,
                title: `Scan queued: ${subject}`,
                message: 'Waiting to scan folder',
              }
            : status === 'processing'
              ? {
                  status: 'running' as const,
                  title: `Scanning ${subject}`,
                  message: 'Scanning folder',
                }
              : status === 'completed'
                ? {
                    status: 'done' as const,
                    title: `Scan complete: ${subject}`,
                    message:
                      folderScanJob.found != null
                        ? `${folderScanJob.found} file${folderScanJob.found === 1 ? '' : 's'} found${folderScanJob.created != null ? ` · ${folderScanJob.created} added` : ''}`
                        : 'Folder scan completed',
                  }
                : status === 'superseded'
                  ? {
                      status: 'canceled' as const,
                      title: `Scan stopped: ${subject}`,
                      message: folderScanJob.error || 'The folder scan did not complete',
                    }
                  : {
                      status: 'failed' as const,
                      title: `Scan failed: ${subject}`,
                      message: folderScanJob.error || 'The folder scan did not complete',
                    }
        return {
          id: `scan-${folderScanJob.jobId}`,
          kind: 'folder-scan' as const,
          ...shown,
          description: `Scan book folder: ${subject}`,
          active: shown.status === 'queued' || shown.status === 'running',
          startedAt: folderScanJob.timestamp,
          finishedAt: folderScanJob.finishedAt,
          cancelable: false,
          stale: false,
          to: bookPage(folderScanJob.audiobookId),
          icon: 'ph ph-folder-open',
        }
      }),
  )

  const deleteJobs = computed<JobEntry[]>(() =>
    deleteOperationsStore.operations
      .filter((deleteOperation) => !deleteOperation.dismissed)
      .map((deleteOperation) => {
        const active = deleteOperation.status === 'deleting'
        const isBulk = deleteOperation.kind === 'bulk'
        const title = active
          ? isBulk
            ? deleteOperation.title
            : `Deleting ${deleteOperation.title}`
          : deleteOperation.status === 'completed'
            ? isBulk
              ? `Deleted ${deleteOperation.deleted} audiobook${deleteOperation.deleted === 1 ? '' : 's'}`
              : `Deleted ${deleteOperation.title}`
            : isBulk
              ? `Delete incomplete: ${deleteOperation.deleted}/${deleteOperation.total} audiobooks`
              : `Delete failed: ${deleteOperation.title}`
        const message = isBulk
          ? active
            ? deleteOperation.currentTitle
              ? `${deleteOperation.processed}/${deleteOperation.total} · ${deleteOperation.currentTitle}`
              : `${deleteOperation.processed}/${deleteOperation.total}`
            : deleteOperation.status === 'completed'
              ? `${deleteOperation.deleted}/${deleteOperation.total} deleted`
              : `${deleteOperation.deleted}/${deleteOperation.total} deleted · ${deleteOperation.failed} failed${deleteOperation.error ? ` · ${deleteOperation.error}` : ''}`
          : active
            ? 'Removing audiobook from library'
            : deleteOperation.status === 'completed'
              ? 'Removed from library'
              : deleteOperation.error || 'Could not remove audiobook from library'
        return {
          id: deleteOperation.id,
          kind: 'delete' as const,
          title,
          description: isBulk
            ? `Delete ${deleteOperation.total} audiobook${deleteOperation.total === 1 ? '' : 's'}`
            : `Delete ${deleteOperation.title}`,
          message,
          status: active
            ? ('running' as const)
            : deleteOperation.status === 'completed'
              ? ('done' as const)
              : ('failed' as const),
          active,
          // A single delete has no meaningful percentage
          progress: active && isBulk ? deleteOperation.progress : undefined,
          startedAt: deleteOperation.startedAt,
          finishedAt: deleteOperation.finishedAt,
          cancelable: false,
          stale: false,
          icon: 'ph ph-file-remove',
        }
      }),
  )

  // The job log: the scans deleted from it stay for the Library Import scan history only
  const jobs = computed<JobEntry[]>(() => [
    ...libraryImportJobs.value.filter((jobEntry) => !jobEntry.deleted),
    ...moveJobs.value,
    ...folderScanJobs.value,
    ...deleteJobs.value,
  ])

  const hasActiveJobs = computed(() => jobs.value.some((jobEntry) => jobEntry.active))

  // ─── Job notifications (the header's cog) ─────────────────────────────────
  // The job log's jobs, less those dismissed from the notifications. A job is dismissed as it was
  // then: a running job dismissed goes on in the background and shows again when it ends.

  function notificationKey(jobEntry: JobEntry): string {
    return `${jobEntry.id}:${jobEntry.active ? 'active' : jobEntry.status}`
  }

  const hiddenNotificationKeys = ref<string[]>(loadHiddenNotificationKeys())

  const notificationJobs = computed(() => {
    const hidden = new Set(hiddenNotificationKeys.value)
    return jobs.value.filter((jobEntry) => !hidden.has(notificationKey(jobEntry)))
  })

  function dismissNotification(jobId: string) {
    const jobEntry = jobs.value.find((candidate) => candidate.id === jobId)
    if (jobEntry) hideNotifications([notificationKey(jobEntry)])
  }

  function clearNotifications() {
    hideNotifications(jobs.value.map(notificationKey))
  }

  function hideNotifications(keys: string[]) {
    // Only the keys of the jobs still in the log are kept: the others can't come back
    const inLog = new Set(jobs.value.map((jobEntry) => `${jobEntry.id}:`))
    const keptHiddenKeys = [...new Set([...hiddenNotificationKeys.value, ...keys])].filter(
      (hiddenKey) => inLog.has(hiddenKey.slice(0, hiddenKey.lastIndexOf(':') + 1)),
    )
    hiddenNotificationKeys.value = keptHiddenKeys
    try {
      sessionStorage.setItem(HIDDEN_NOTIFICATIONS_SESSION_KEY, JSON.stringify(keptHiddenKeys))
    } catch {
      /* non-fatal */
    }
  }

  function loadHiddenNotificationKeys(): string[] {
    try {
      const savedHiddenKeys = JSON.parse(
        sessionStorage.getItem(HIDDEN_NOTIFICATIONS_SESSION_KEY) ?? '[]',
      )
      return Array.isArray(savedHiddenKeys)
        ? savedHiddenKeys.filter((hiddenKey) => typeof hiddenKey === 'string')
        : []
    } catch {
      return []
    }
  }

  // ─── Job log (the Jobs page) ──────────────────────────────────────────────

  function dismiss(jobId: string) {
    const jobEntry = jobs.value.find((candidate) => candidate.id === jobId)
    if (jobEntry?.kind === 'library-import-scan')
      libraryImportStore.dismissScan(jobExternalIdOfEntry(jobId))
    else if (jobEntry?.kind === 'folder-scan')
      scanNotificationsStore.dismiss(jobId.slice('scan-'.length))
    else if (jobEntry?.kind === 'delete') deleteOperationsStore.dismiss(jobId)
  }

  // The stale jobs are removed from the job log (a Library Import scan stays in its scan history)
  function clearStale() {
    const staleJobEntries = jobs.value.filter((jobEntry) => jobEntry.stale)
    const staleScanIds = staleJobEntries
      .filter((jobEntry) => jobEntry.kind === 'library-import-scan')
      .map((jobEntry) => jobExternalIdOfEntry(jobEntry.id))
    if (staleScanIds.length > 0) libraryImportStore.deleteScans(staleScanIds)
    for (const jobEntry of staleJobEntries)
      if (jobEntry.kind !== 'library-import-scan') dismiss(jobEntry.id)
  }

  // The jobs that ended are removed from the job log (a Library Import scan stays in its scan
  // history); the running ones stay
  function clearFinished() {
    libraryImportStore.clearFinishedScans()
    scanNotificationsStore.clearFinished()
    deleteOperationsStore.clearFinished()
  }

  async function cancel(jobId: string) {
    const jobEntry = jobs.value.find((candidate) => candidate.id === jobId)
    if (jobEntry?.kind === 'library-import-scan' && jobEntry.cancelable)
      await libraryImportStore.cancelScan()
  }

  // Asks the server which Library Import scans still have their results (see the Library Import store)
  function checkScanResults() {
    libraryImportStore.checkScanResults()
  }

  return {
    checkScanResults,
    jobs,
    libraryImportJobs,
    clearStale,
    notificationJobs,
    hasActiveJobs,
    dismiss,
    clearFinished,
    cancel,
    dismissNotification,
    clearNotifications,
  }
})
