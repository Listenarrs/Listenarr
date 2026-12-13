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
import { computed, ref, watch } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useLibraryImportStore, type LibraryImportScanTask } from '@/stores/libraryImport'
import { JOBS_MENU_READ_STORAGE_KEY, formatClockTime, toMenuItem } from '@/utils/jobDisplay'
import { useMenuReadState } from '@/composables/useMenuReadState'
import { describeScanFailure } from '@/utils/libraryImportScanFailure'
import { clearableScan, staleScanIds } from '@/utils/libraryImportScanStaleness'
import { isActiveScanStatus, sessionScansNewestFirst } from '@/utils/libraryImportScanTask'
import { SCAN_CANCELED_ELSEWHERE } from '@/utils/libraryImportScanFailure'
import { settledDetails } from '@/utils/libraryImportScanNotices'
import { useMoveJobsStore } from '@/stores/moveJobs'
import { useLibraryStore } from '@/stores/library'

// For now the job log holds Library Import scans and library moves; folder scans and deletes stay
// under the bell, as on canary (they will come back as jobs later)
export type JobKind = 'library-import-scan' | 'move'

const LIBRARY_IMPORT_SCAN_JOB_PREFIX = 'library-import-scan-'

// The job entry of a Library Import scan, named by the scan's job external id
export function libraryImportScanJobEntryId(jobExternalId: string): string {
  return `${LIBRARY_IMPORT_SCAN_JOB_PREFIX}${jobExternalId}`
}

function jobExternalIdOfEntry(jobEntryId: string): string {
  return jobEntryId.slice(LIBRARY_IMPORT_SCAN_JOB_PREFIX.length)
}

// waiting: the job needs the user's choice before it goes on (a Library Import scan queued behind
// another job)
export type JobStatus = 'queued' | 'waiting' | 'running' | 'done' | 'failed' | 'canceled'

// Where a scan comes from, from this browser's point of view: it clicked Scan ('here', any of its
// tabs), it clicked Scan and joined the scan another browser had running on the folder ('joined'),
// or it only saw the scan another browser started ('elsewhere')
export type ScanOrigin = 'here' | 'joined' | 'elsewhere'

// One background job, whatever store it comes from: what the Jobs menu and the Jobs page show
export interface JobEntry {
  id: string
  kind: JobKind
  title: string
  // What the job works on: "Scan root dir: /media/audiobooks"
  description: string
  message: string
  status: JobStatus
  // Queued or running: shown with a spinner (or its progress); the Jobs page can't dismiss it (the
  // cog can hide it, and shows it again when it ends)
  active: boolean
  // A percentage, for the jobs that know one (moves)
  progress?: number
  startedAt?: string
  finishedAt?: string
  // The page the job was started from (none for a stale job)
  to?: RouteLocationRaw
  cancelable: boolean
  // Why Cancel is shown but can't be pressed: the cancel is on its way to the server
  cancelBlockedReason?: string
  // The root folder a scan is of (a move has none)
  rootFolderId?: number
  // Where a scan comes from (a move has no origin)
  origin?: ScanOrigin
  // A scan another browser started (this page's start joined it, or the server's list showed it):
  // canceling it stops it there too, so the page asks first
  startedElsewhere?: boolean
  // A scan of another browser the page found when it opened, still in the state it was found in
  // (running, or already over): not news for the cog until it changes
  foundAtOpen?: boolean
  // Replaced by a more recent job on the same target, or its results lost: its results are no
  // longer the ones shown
  stale: boolean
  // Why a job can't be cleared yet (a scan whose cancel the server has not answered:
  // erased, its cancel would never be sent again)
  clearBlockedReason?: string
  // Stale because the server lost its results (it restarted, or they expired): known when the
  // session comes back, so not news for the job notifications
  resultsLost?: boolean
  // The Action column's button, for the jobs that have results to show
  action?: JobAction
  icon: string
}

export interface JobAction {
  // What it leads to: the job as it runs, or its results
  kind: 'follow' | 'results'
  label: 'Follow job progress' | 'See job results'
  to?: RouteLocationRaw
  // Why the button is disabled
  disabledReason?: string
}

// The jobs dismissed from the job notifications (the header's cog): they stay in the job log
const HIDDEN_NOTIFICATIONS_SESSION_KEY = 'listenarr.jobs.notifications.hidden'

const STALE_SCAN_REASON =
  'Stale result: this scan was replaced by a more recent scan of the same folder'
const CANCEL_ON_ITS_WAY_REASON = 'The cancel is on its way to the server'
const CANCEL_UNANSWERED_REASON =
  'Its cancel is not answered yet: it can be cleared once the server answers it'
const STALE_SCAN_FROM_ELSEWHERE_REASON =
  'Stale result: this scan was replaced by a more recent scan of the same folder, from another browser'
const RESULTS_GONE_REASON =
  'Stale result: the server no longer has the results of this scan (it restarted, or they expired)'

const ORIGIN_DETAILS: Record<Exclude<ScanOrigin, 'here'>, string> = {
  joined: 'Started by another browser; your Scan joined it',
  elsewhere: 'Started by another browser',
}
const CANCELED_ELSEWHERE_DETAILS = 'canceled from another browser'

function scanOrigin(scanTask: LibraryImportScanTask): ScanOrigin {
  if (scanTask.joined) return 'joined'
  return scanTask.startedElsewhere ? 'elsewhere' : 'here'
}

// The background jobs of the session: Library Import scans and library moves, for now.
// The jobs stay in their own stores; this one only lists them and routes dismiss, clear and cancel.
export const useJobsStore = defineStore('jobs', () => {
  const libraryImportStore = useLibraryImportStore()
  const moveJobsStore = useMoveJobsStore()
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

  // One job per scan kept in this browser, newest first. A scan is stale when the server says its
  // results are gone (replaced, expired, unknown), or when it failed or was canceled and its folder
  // has a newer scan (utils/libraryImportScanStaleness).
  const libraryImportJobs = computed<JobEntry[]>(() => {
    const sessionScanTasks = sessionScansNewestFirst(
      libraryImportStore.scanTask,
      libraryImportStore.scanHistory,
    )
    const staleIds = staleScanIds(sessionScanTasks)
    const scansById = new Map(sessionScanTasks.map((task) => [task.jobExternalId, task]))
    return sessionScanTasks.map((sessionScanTask) =>
      libraryImportJob(
        sessionScanTask,
        staleIds.has(sessionScanTask.jobExternalId),
        // The replacing scan not being this browser's own is told with the reason it is stale
        !!sessionScanTask.replacedBy &&
          !!scansById.get(sessionScanTask.replacedBy)?.startedElsewhere,
      ),
    )
  })

  function libraryImportJob(
    scanTask: LibraryImportScanTask,
    stale: boolean,
    replacedFromElsewhere: boolean,
  ): JobEntry {
    const folder = scanTask.folderName || 'root folder'
    const active = isActiveScanStatus(scanTask.status)
    const startedAt = formatClockTime(scanTask.startedAt)
    const unmatchedBooks =
      scanTask.itemCount === 1 ? '1 unmatched book' : `${scanTask.itemCount ?? 0} unmatched books`
    // What the job says it is: the page's own requests and the server's states
    const shown =
      scanTask.status === 'canceling'
        ? {
            status: 'running' as const,
            title: `Canceling the scan of ${folder}`,
            message: `Library Import · canceling since ${startedAt}`,
            icon: 'ph ph-folder-open',
          }
        : scanTask.waitingForUser
          ? {
              status: 'waiting' as const,
              title: `Scanning ${folder} for unmatched files`,
              message: `Library Import · Waiting for you: the other scan of ${scanTask.waitingForUser.blockedBy.rootFolderPath} started at ${formatClockTime(scanTask.waitingForUser.blockedBy.startedAt)}`,
              icon: 'ph ph-folder-open',
            }
          : active
            ? {
                status: scanTask.status === 'queued' ? ('queued' as const) : ('running' as const),
                title: `Scanning ${folder} for unmatched files`,
                message: `Library Import · started at ${startedAt}`,
                icon: 'ph ph-folder-open',
              }
            : scanTask.status === 'failed'
              ? {
                  status: 'failed' as const,
                  title: `Scan of ${folder} failed`,
                  message: scanTask.error || describeScanFailure(scanTask).description,
                  icon: 'ph ph-warning',
                }
              : scanTask.status === 'canceled'
                ? {
                    status: 'canceled' as const,
                    title: `Scan of ${folder} canceled`,
                    message: 'Library Import',
                    icon: 'ph ph-prohibit',
                  }
                : scanTask.status === 'invalid'
                  ? {
                      // Queued, running or done when the server forgot it (a restart): the page
                      // can't say it finished, nor how many books it found
                      status: 'done' as const,
                      title: `Scan of ${folder} is no longer known to the server`,
                      message: 'Library Import · the server has no trace of it',
                      icon: 'ph ph-question',
                    }
                  : {
                      // Done, replaced or expired: they did finish
                      status: 'done' as const,
                      title: `Scan of ${folder} finished`,
                      message: unmatchedBooks,
                      icon: 'ph ph-check-circle',
                    }
    const origin = scanOrigin(scanTask)
    const folderPage: RouteLocationRaw = {
      name: 'library-import',
      query: { rootFolder: String(scanTask.rootFolderId) },
    }
    const resultsLost = scanTask.status === 'expired' || scanTask.status === 'invalid'
    // A failed or canceled scan had no results to lose: it says why it has none
    const disabledReason =
      scanTask.status === 'failed'
        ? 'This scan has no results: it failed'
        : scanTask.status === 'canceled'
          ? 'This scan has no results: it was canceled'
          : scanTask.status === 'replaced'
            ? replacedFromElsewhere
              ? STALE_SCAN_FROM_ELSEWHERE_REASON
              : STALE_SCAN_REASON
            : resultsLost
              ? RESULTS_GONE_REASON
              : undefined
    return {
      id: libraryImportScanJobEntryId(scanTask.jobExternalId),
      kind: 'library-import-scan',
      rootFolderId: scanTask.rootFolderId,
      ...shown,
      origin,
      message: [
        shown.message,
        origin === 'here' ? undefined : ORIGIN_DETAILS[origin],
        scanTask.waitedBehind ? `Waited behind the scan of ${scanTask.waitedBehind}` : undefined,
        scanTask.errorReason === SCAN_CANCELED_ELSEWHERE && scanTask.status === 'canceled'
          ? CANCELED_ELSEWHERE_DETAILS
          : undefined,
        scanTask.resolvedAutomatically ? settledDetails(scanTask.resolvedAutomatically) : undefined,
      ]
        .filter(Boolean)
        .join(' · '),
      description: `Scan root dir: ${scanTask.folderPath || scanTask.folderName || 'unknown'}`,
      active,
      startedAt: scanTask.startedAt,
      finishedAt: scanTask.finishedAt ?? undefined,
      cancelable: active,
      // The cancel is on its way: asking again would send nothing
      cancelBlockedReason: scanTask.status === 'canceling' ? CANCEL_ON_ITS_WAY_REASON : undefined,
      startedElsewhere: !!scanTask.joined || !!scanTask.startedElsewhere,
      foundAtOpen: scanTask.foundAtOpenActive === active,
      stale,
      clearBlockedReason: clearableScan(scanTask) ? undefined : CANCEL_UNANSWERED_REASON,
      resultsLost,
      to: stale ? undefined : folderPage,
      action: {
        kind: active ? 'follow' : 'results',
        label: active ? 'Follow job progress' : 'See job results',
        to: disabledReason ? undefined : folderPage,
        disabledReason,
      },
    }
  }

  // The scans of the folder Library Import shows are read as they change while the user looks at it:
  // he sees them on the results area (the wheel, the reveal), so the cog has no news in them. Looked
  // at again whenever he comes back to the folder: what happened meanwhile counted until then
  const cogReadState = useMenuReadState(JOBS_MENU_READ_STORAGE_KEY)
  watch(
    [
      libraryImportJobs,
      () => libraryImportStore.resultsSeen,
      () => libraryImportStore.rootFolderId,
    ],
    ([scanJobs, looking, shownFolderId]) => {
      if (!looking || shownFolderId === null) return
      cogReadState.markRead(
        scanJobs.filter((scanJob) => scanJob.rootFolderId === shownFolderId).map(toMenuItem),
      )
    },
    { immediate: true },
  )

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

  // The job log
  const jobs = computed<JobEntry[]>(() => [...libraryImportJobs.value, ...moveJobs.value])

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

  // Only stale jobs leave the log (stale scans: a move leaves it once done). A folder's latest scan
  // is what the folder shows: erasing it would leave results whose scan is gone from the history
  const clearable = (jobEntry: JobEntry) => jobEntry.stale && !jobEntry.clearBlockedReason
  const staleJobIds = computed(() => jobs.value.filter(clearable).map((jobEntry) => jobEntry.id))

  // A stale scan is erased, from its scan history too; any other job stays
  function dismiss(jobId: string) {
    const jobEntry = jobs.value.find((candidate) => candidate.id === jobId)
    if (jobEntry?.kind === 'library-import-scan' && clearable(jobEntry))
      libraryImportStore.dismissScan(jobExternalIdOfEntry(jobId))
  }

  // Every stale scan is erased, from its scan history too
  function clearStaleJobs() {
    const staleJobScanIds = jobs.value
      .filter((jobEntry) => clearable(jobEntry) && jobEntry.kind === 'library-import-scan')
      .map((jobEntry) => jobExternalIdOfEntry(jobEntry.id))
    if (staleJobScanIds.length > 0) libraryImportStore.deleteScans(staleJobScanIds)
  }

  async function cancel(jobId: string) {
    const jobEntry = jobs.value.find((candidate) => candidate.id === jobId)
    if (jobEntry?.kind === 'library-import-scan' && jobEntry.cancelable)
      await libraryImportStore.cancelScan(jobExternalIdOfEntry(jobEntry.id))
  }

  // Asks the server which Library Import scans still have their results (see the Library Import store)
  function checkScanResults() {
    libraryImportStore.checkScanResults()
  }

  return {
    checkScanResults,
    jobs,
    libraryImportJobs,
    notificationJobs,
    hasActiveJobs,
    dismiss,
    staleJobIds,
    clearStaleJobs,
    cancel,
    dismissNotification,
    clearNotifications,
  }
})
