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
import { computed, watch } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useScanJobsStore } from '@/stores/scanJobs'
import type { ScanJob } from '@/stores/libraryImportScanJobs'
import { getBrowserId, getSessionId } from '@/services/jobEvents/jobEventIdentity'
import {
  ERASED_JOBS_STORAGE_KEY,
  JOBS_MENU_READ_STORAGE_KEY,
  formatClockTime,
  toMenuItem,
} from '@/utils/jobDisplay'
import { useHiddenKeys } from '@/composables/useHiddenKeys'
import { useMenuReadState } from '@/composables/useMenuReadState'
import { describeScanFailure } from '@/utils/libraryImportScanFailure'
import { canceledFrom, scanTag } from '@/utils/libraryImportScanJobActors'
import { settledDetails } from '@/utils/libraryImportScanNotices'
import { staleScanIds } from '@/utils/libraryImportScanStaleness'
import { waitingForStopNotice, type ScanTaskStatus } from '@/utils/libraryImportScanTask'

// For now the job log holds Library Import scans; folder scans, deletes and library moves stay under
// the bell and the Activity list, as on canary (they will come back as jobs later)
export type JobKind = 'library-import-scan'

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
  // Queued or running: shown with a spinner; the Jobs page can't dismiss it (the
  // cog can hide it, and shows it again when it ends)
  active: boolean
  startedAt?: string
  finishedAt?: string
  // The page the job was started from (none for a stale job)
  to?: RouteLocationRaw
  cancelable: boolean
  // Why Cancel is shown but can't be pressed: the cancel is on its way to the server
  cancelBlockedReason?: string
  // The root folder a scan is of
  rootFolderId?: number
  // Where a scan comes from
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

// What the user hid in this tab, kept for its session and told to the browser's other tabs: the jobs
// dismissed from the job notifications (the header's cog; they stay in the job log), and the stale jobs
// erased from the log (the Jobs page's Dismiss and Clear stale; the server knows nothing of it)
export const HIDDEN_NOTIFICATIONS_STORAGE_KEY = 'listenarr.jobs.notifications.hidden'
export { ERASED_JOBS_STORAGE_KEY }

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

// The background jobs of the session: Library Import scans, for now. The scans are the server's, told to
// this tab by its job event service; this store lists them as jobs and routes dismiss, clear and cancel.
export const useJobsStore = defineStore('jobs', () => {
  const libraryImportStore = useLibraryImportStore()
  const scanJobs = useScanJobsStore()
  const rootFolders = useRootFoldersStore()
  const hiddenNotifications = useHiddenKeys(HIDDEN_NOTIFICATIONS_STORAGE_KEY)
  const erasedJobs = useHiddenKeys(ERASED_JOBS_STORAGE_KEY)
  const own = () => ({ browserId: getBrowserId(), sessionId: getSessionId() })

  // One job per scan the tab knows, newest first (the model keeps them so). A scan is stale when the
  // server says its results are gone (replaced, expired), or when it failed or was canceled and its
  // folder has a newer scan (utils/libraryImportScanStaleness)
  const libraryImportJobs = computed<JobEntry[]>(() => {
    const scans = scanJobs.jobs
    const staleIds = staleScanIds(
      scans.map((scan) => ({
        jobExternalId: scan.jobExternalId,
        rootFolderId: scan.rootFolderId,
        status: scan.status as ScanTaskStatus,
      })),
    )
    const scansById = new Map(scans.map((scan) => [scan.jobExternalId, scan]))
    return scans
      .filter((scan) => !erasedJobs.keys.value.includes(scan.jobExternalId))
      .map((scan) => {
        const replacer = scan.replacedBy ? scansById.get(scan.replacedBy) : undefined
        return libraryImportJob(
          scan,
          staleIds.has(scan.jobExternalId),
          // The replacing scan not being this browser's own is told with the reason it is stale
          !!replacer && scanTag(replacer, own()) !== 'This browser',
        )
      })
  })

  function scanOrigin(scan: ScanJob): ScanOrigin {
    const tag = scanTag(scan, own())
    return tag === 'This browser' ? 'here' : tag === 'Joined' ? 'joined' : 'elsewhere'
  }

  function libraryImportJob(
    scan: ScanJob,
    stale: boolean,
    replacedFromElsewhere: boolean,
  ): JobEntry {
    const folder = rootFolders.folders.find((rootFolder) => rootFolder.id === scan.rootFolderId)
    const folderName = folder?.name || 'root folder'
    const active = scan.status === 'queued' || scan.status === 'running'
    const startedAt = formatClockTime(scan.startedAt)
    const unmatchedBooks =
      scan.itemCount === 1 ? '1 unmatched book' : `${scan.itemCount ?? 0} unmatched books`
    const origin = scanOrigin(scan)
    // A replaced or expired scan still ended the way it did
    const outcome = scan.endedAs ?? scan.status
    // Waits for the user: it queued behind another job, nobody answered, and this browser started it
    // (a scan another browser started waits for nobody here)
    const waiting =
      scan.status === 'queued' &&
      !!scan.blockedBy &&
      !scan.blockedBy.endedAs &&
      !scan.acknowledgedBy &&
      origin === 'here'
    // Behind a scan that ended: it runs once the worker leaves it, nobody has anything to answer
    const blockerEnded = scan.status === 'queued' ? scan.blockedBy?.endedAs : undefined
    // What the job says it is: this tab's own requests and the server's states
    const shown = scan.canceling
      ? {
          status: 'running' as const,
          title: `Canceling the scan of ${folderName}`,
          message: `Library Import · canceling since ${startedAt}`,
          icon: 'ph ph-folder-open',
        }
      : waiting
        ? {
            status: 'waiting' as const,
            title: `Scanning ${folderName} for unmatched files`,
            message: `Library Import · Waiting for you: the other scan of ${scan.blockedBy!.rootFolderPath} started at ${formatClockTime(scan.blockedBy!.startedAt)}`,
            icon: 'ph ph-folder-open',
          }
        : active
          ? {
              status: scan.status === 'queued' ? ('queued' as const) : ('running' as const),
              title: `Scanning ${folderName} for unmatched files`,
              message: blockerEnded
                ? `Library Import · ${waitingForStopNotice(blockerEnded).toLowerCase()}`
                : `Library Import · started at ${startedAt}`,
              icon: 'ph ph-folder-open',
            }
          : outcome === 'failed'
            ? {
                status: 'failed' as const,
                title: `Scan of ${folderName} failed`,
                message: scan.error || describeScanFailure(scan).description,
                icon: 'ph ph-warning',
              }
            : outcome === 'canceled'
              ? {
                  status: 'canceled' as const,
                  title: `Scan of ${folderName} canceled`,
                  message: 'Library Import',
                  icon: 'ph ph-prohibit',
                }
              : {
                  // Done, replaced or expired: they did finish
                  status: 'done' as const,
                  title: `Scan of ${folderName} finished`,
                  message: unmatchedBooks,
                  icon: 'ph ph-check-circle',
                }
    const folderPage: RouteLocationRaw = {
      name: 'library-import',
      query: { rootFolder: String(scan.rootFolderId) },
    }
    const resultsLost = scan.status === 'expired'
    // A failed or canceled scan had no results to lose: it says why it has none
    const disabledReason =
      scan.status === 'failed'
        ? 'This scan has no results: it failed'
        : scan.status === 'canceled'
          ? 'This scan has no results: it was canceled'
          : scan.status === 'replaced'
            ? replacedFromElsewhere
              ? STALE_SCAN_FROM_ELSEWHERE_REASON
              : STALE_SCAN_REASON
            : resultsLost
              ? RESULTS_GONE_REASON
              : undefined
    const canceledBy = outcome === 'canceled' ? canceledFrom(scan.lastChangeBy, own()) : null
    return {
      id: libraryImportScanJobEntryId(scan.jobExternalId),
      kind: 'library-import-scan',
      rootFolderId: scan.rootFolderId,
      ...shown,
      origin,
      message: [
        shown.message,
        origin === 'here' ? undefined : ORIGIN_DETAILS[origin],
        scan.waitedBehind ? `Waited behind the scan of ${scan.waitedBehind}` : undefined,
        canceledBy ? `canceled from ${canceledBy}` : undefined,
        scan.settledAutomatically ? settledDetails('started-after-wait') : undefined,
      ]
        .filter(Boolean)
        .join(' · '),
      description: `Scan root dir: ${folder?.path || scan.rootFolderPath || 'unknown'}`,
      active,
      startedAt: scan.startedAt,
      finishedAt: scan.finishedAt ?? undefined,
      cancelable: active,
      // The cancel is on its way: asking again would send nothing
      cancelBlockedReason: scan.canceling ? CANCEL_ON_ITS_WAY_REASON : undefined,
      startedElsewhere: origin !== 'here',
      foundAtOpen: scan.foundAtOpen,
      stale,
      clearBlockedReason: scan.canceling ? CANCEL_UNANSWERED_REASON : undefined,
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
    ([scanJobEntries, looking, shownFolderId]) => {
      if (!looking || shownFolderId === null) return
      cogReadState.markRead(
        scanJobEntries.filter((scanJob) => scanJob.rootFolderId === shownFolderId).map(toMenuItem),
      )
    },
    { immediate: true },
  )

  // The job log
  const jobs = computed<JobEntry[]>(() => libraryImportJobs.value)

  const hasActiveJobs = computed(() => jobs.value.some((jobEntry) => jobEntry.active))

  // ─── Job notifications (the header's cog) ─────────────────────────────────
  // The job log's jobs, less those dismissed from the notifications. A job is dismissed as it was
  // then: a running job dismissed goes on in the background and shows again when it ends.

  function notificationKey(jobEntry: JobEntry): string {
    return `${jobEntry.id}:${jobEntry.active ? 'active' : jobEntry.status}`
  }

  const notificationJobs = computed(() => {
    const hidden = new Set(hiddenNotifications.keys.value)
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
    hiddenNotifications.hide(keys, (hiddenKey) =>
      inLog.has(hiddenKey.slice(0, hiddenKey.lastIndexOf(':') + 1)),
    )
  }

  // ─── Job log (the Jobs page) ──────────────────────────────────────────────

  // Only stale jobs leave the log (stale scans). A folder's latest scan
  // is what the folder shows: erasing it would leave results whose scan is gone from the history
  const clearable = (jobEntry: JobEntry) => jobEntry.stale && !jobEntry.clearBlockedReason
  const staleJobIds = computed(() => jobs.value.filter(clearable).map((jobEntry) => jobEntry.id))

  // Only the scans the tab still knows are kept as erased: the others can't come back
  function erase(jobExternalIds: string[]) {
    const known = new Set(scanJobs.jobs.map((scan) => scan.jobExternalId))
    erasedJobs.hide(jobExternalIds, (jobExternalId) => known.has(jobExternalId))
  }

  // A stale scan is erased; any other job stays
  function dismiss(jobId: string) {
    const jobEntry = jobs.value.find((candidate) => candidate.id === jobId)
    if (jobEntry?.kind === 'library-import-scan' && clearable(jobEntry))
      erase([jobExternalIdOfEntry(jobId)])
  }

  // Every stale scan is erased
  function clearStaleJobs() {
    const staleJobScanIds = jobs.value
      .filter((jobEntry) => clearable(jobEntry) && jobEntry.kind === 'library-import-scan')
      .map((jobEntry) => jobExternalIdOfEntry(jobEntry.id))
    if (staleJobScanIds.length > 0) erase(staleJobScanIds)
  }

  async function cancel(jobId: string) {
    const jobEntry = jobs.value.find((candidate) => candidate.id === jobId)
    if (jobEntry?.kind === 'library-import-scan' && jobEntry.cancelable)
      await scanJobs.cancel(jobExternalIdOfEntry(jobEntry.id))
  }

  return {
    jobs,
    // Whether the scans were fetched once: the list the page opens on is no news to reveal
    synced: computed(() => scanJobs.synced),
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
