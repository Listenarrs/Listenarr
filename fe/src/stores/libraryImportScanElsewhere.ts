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
import type { ScanTaskCore } from '@/stores/libraryImportScanTasks'
import { onScopeDispose } from 'vue'
import { apiService } from '@/services/api'
import type { UnmatchedScanJobChangedPayload } from '@/services/signalr'
import { followUnmatchedScanJob } from '@/services/unmatchedScanJob'
import { useRootFoldersStore } from '@/stores/rootFolders'
import type {
  UnmatchedFilesResponse,
  UnmatchedScanJobListItem,
  UnmatchedScanServerStatus,
} from '@/types'
import { SCAN_CANCELED_ELSEWHERE } from '@/utils/libraryImportScanFailure'
import {
  endedScanPatch,
  type ScanServerState,
  serverStatusKind,
} from '@/utils/libraryImportScanServerState'
import { loadErasedScanIds, withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  isActiveScanStatus,
  isFollowedScanStatus,
  type LibraryImportScanTask,
  SCAN_END_UNREADABLE_MESSAGE,
  type ScanTaskStatus,
} from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'

// What the page shows of a job the server lists. Replaced and Expired are never listed (the server
// lists the jobs it holds, not the ones it remembers)
const LISTED_JOB_STATUSES: Partial<Record<string, ScanTaskStatus>> = {
  queued: 'queued',
  running: 'running',
  completed: 'done',
  failed: 'failed',
  canceled: 'canceled',
}

// The failure reason of a listed failed job that came without one
const LISTED_FAILURE_REASON = 'scan-failed'

// The server and the page may write the same folder path with another separator or a trailing one
const folderPathKey = (folderPath: string) => folderPath.replace(/\\/g, '/').replace(/\/+$/, '')

// Newest first, as the history is kept; scans started at the same time keep their order
const startedNewestFirst = (left: LibraryImportScanTask, right: LibraryImportScanTask) =>
  Date.parse(right.startedAt) - Date.parse(left.startedAt)

// The scans other browsers started: the jobs the server holds that this page never saw. They are
// listed in the history (never as the page's current scan), followed while they are active, and can
// be canceled from the Jobs page after the user is asked
export function installScanElsewhere(core: ScanTaskCore) {
  const { scanHistory } = core

  // A listed job this browser does not have yet, as a scan. Null when its folder is not one of the
  // page's (removed since) or its status is not one the page shows
  function _scanOfListedJob(
    listedJob: UnmatchedScanJobListItem,
    foundAtOpen: boolean,
  ): LibraryImportScanTask | null {
    const kind = serverStatusKind(listedJob.status)
    const status = kind ? LISTED_JOB_STATUSES[kind] : undefined
    const folderKey = folderPathKey(listedJob.rootFolderPath)
    const folder = useRootFoldersStore().folders.find(
      (rootFolder) => folderPathKey(rootFolder.path) === folderKey,
    )
    if (!status || !folder) return null
    const active = isActiveScanStatus(status)
    return {
      jobExternalId: listedJob.jobExternalId,
      rootFolderId: folder.id,
      ...core.folderLabels(folder.id),
      status,
      startedAt: listedJob.enqueuedAt,
      finishedAt: active ? null : (listedJob.completedAt ?? null),
      error: null,
      errorReason:
        status === 'failed'
          ? (listedJob.errorReason ?? LISTED_FAILURE_REASON)
          : status === 'canceled'
            ? SCAN_CANCELED_ELSEWHERE
            : null,
      itemCount: listedJob.itemCount ?? null,
      startedElsewhere: true,
      ...(foundAtOpen ? { foundAtOpenActive: active } : {}),
    }
  }

  // A job's folder is found among the root folders, which only Library Import loads. Asked from any
  // page, the list and the events load them first, once for all that wait (null when they are there)
  let loadingRootFolders: Promise<void> | null = null

  function _rootFoldersLoading(): Promise<void> | null {
    const rootFolders = useRootFoldersStore()
    if (rootFolders.folders.length > 0) return null
    loadingRootFolders ??= rootFolders.load().finally(() => {
      loadingRootFolders = null
    })
    return loadingRootFolders
  }

  // Under the lock, on the scans read fresh: the jobs the page does not know are added to the
  // history. A job it knows is left to what asks about it already (a followed job's status, a done
  // job's check), so the list can never downgrade or duplicate one; one the user erased stays erased
  function _mergeListedJobs(listedJobs: UnmatchedScanJobListItem[], foundAtOpen: boolean) {
    core.syncSharedState()
    _addUnknownJobs(listedJobs, foundAtOpen)
  }

  // Under the lock, on the scans read fresh
  function _addUnknownJobs(listedJobs: UnmatchedScanJobListItem[], foundAtOpen: boolean) {
    const erasedIds = new Set(loadErasedScanIds())
    const found: LibraryImportScanTask[] = []
    for (const listedJob of listedJobs) {
      if (erasedIds.has(listedJob.jobExternalId) || core.scanOf(listedJob.jobExternalId)) continue
      const scanOfListedJob = _scanOfListedJob(listedJob, foundAtOpen)
      if (scanOfListedJob) found.push(scanOfListedJob)
    }
    if (found.length === 0) return
    core.saveHistory([...found, ...scanHistory.value].sort(startedNewestFirst))
    _followElsewhereScans()
    // What the page found when it opened is not news: the folder's saved results come after it
    if (!foundAtOpen) core.noticeNewerResults()
  }

  // Asks the server for the jobs it holds, and merges them. Gives the ids it listed, or null when the
  // server did not answer (nothing can be concluded then). Never awaited by the page: a server that
  // does not answer only means the list is not there yet
  async function askServerJobs({ foundAtOpen = false } = {}): Promise<Set<string> | null> {
    let listedJobs: UnmatchedScanJobListItem[]
    try {
      listedJobs = await apiService.getUnmatchedJobs()
    } catch (listError) {
      logger.debug('[libraryImport] Failed to list the server jobs:', listError)
      return null
    }
    // Nothing listed, nothing to merge: no need to take the lock
    if (!Array.isArray(listedJobs) || listedJobs.length === 0) return new Set()
    await _rootFoldersLoading()
    await withScanStateLock(() => {
      // Disposed while the list was on its way, or the merge waited for the lock: nothing would stop
      // the jobs it would follow
      if (core.disposed) return
      _mergeListedJobs(listedJobs, foundAtOpen)
    })
    return new Set(listedJobs.map((listedJob) => listedJob.jobExternalId))
  }

  // The server says a job was created or taken by its worker. A job the page does not know is listed
  // at once, as the list would, and followed. A job of another browser it knows moves from queued
  // to running; whatever else it holds (an end, a request of its own) is left to what asks about it
  function jobStartedElsewhere(change: UnmatchedScanJobChangedPayload) {
    const rootFoldersLoading = _rootFoldersLoading()
    return rootFoldersLoading
      ? rootFoldersLoading.then(() => _applyStartedElsewhere(change))
      : _applyStartedElsewhere(change)
  }

  function _applyStartedElsewhere(change: UnmatchedScanJobChangedPayload) {
    return withScanStateLock(() => {
      if (core.disposed) return
      core.syncSharedState()
      const knownScan = core.scanOf(change.jobExternalId)
      if (knownScan) {
        if (
          knownScan.startedElsewhere &&
          knownScan.status === 'queued' &&
          change.status === 'Processing'
        )
          core.patchScan(change.jobExternalId, { status: 'running' })
        return
      }
      _addUnknownJobs(
        [
          {
            jobExternalId: change.jobExternalId,
            rootFolderPath: change.rootFolderPath ?? '',
            status: change.status as UnmatchedScanServerStatus,
            enqueuedAt: change.startedAt ?? new Date().toISOString(),
          },
        ],
        false,
      )
    })
  }

  // One follower per active job of another browser, whichever tab started following it: its status
  // is asked every few seconds until it ends
  const followers = new Map<string, () => void>()

  // Called after every sync of the scans: follows the active jobs of the history that are not
  // followed yet, and stops following those that ended, were erased, or became this page's own (it
  // joined them)
  function _followElsewhereScans() {
    if (core.disposed) return
    // Nobody is followed for a user who logged out
    const wanted = new Set(
      core.signedOut
        ? []
        : scanHistory.value
            .filter((scan) => scan.startedElsewhere && isFollowedScanStatus(scan.status))
            .map((scan) => scan.jobExternalId),
    )
    for (const [jobExternalId, stopFollowing] of followers)
      if (!wanted.has(jobExternalId)) {
        stopFollowing()
        followers.delete(jobExternalId)
      }
    for (const jobExternalId of wanted)
      if (!followers.has(jobExternalId))
        followers.set(
          jobExternalId,
          followUnmatchedScanJob(jobExternalId, (scanState) => {
            void _applyFollowedState(jobExternalId, scanState).catch((followError) =>
              logger.debug(
                '[libraryImport] Failed to apply a job of another browser:',
                followError,
              ),
            )
          }),
        )
  }

  // Under the lock: what a followed job's state does to its scan, if it is still followed (another
  // tab may have ended it, or the user canceled it)
  function _applyFollowedState(jobExternalId: string, scanState: ScanServerState) {
    return withScanStateLock(() => {
      if (core.disposed) return
      core.syncSharedState()
      const followedScan = scanHistory.value.find((scan) => scan.jobExternalId === jobExternalId)
      if (!followedScan?.startedElsewhere || !isFollowedScanStatus(followedScan.status)) return
      if (scanState.kind === 'queued' || scanState.kind === 'running') {
        if (followedScan.status !== scanState.kind)
          core.patchScan(jobExternalId, { status: scanState.kind })
        return
      }
      // The follower stopped itself with the end; the next sync drops it from the followers
      if (scanState.kind === 'completed') finishWithResults(jobExternalId, scanState.response)
      else core.patchScan(jobExternalId, endedScanPatch(scanState, false, new Date().toISOString()))
    })
  }

  // Under the lock: the job of another browser completed. Its results go to the rows when its folder
  // is the one shown (nothing else is touched: a Start Matching on another folder goes on). Results
  // that cannot be read end the scan failed, never done without rows
  function finishWithResults(jobExternalId: string, unmatchedResults: UnmatchedFilesResponse) {
    const finishedScan = scanHistory.value.find((scan) => scan.jobExternalId === jobExternalId)
    if (!finishedScan) return
    const finishedAt = unmatchedResults.completedAt ?? new Date().toISOString()
    // The rows of the folder shown stay when the user can be shown the change, or must not lose them:
    // this browser scans the folder, Start Matching works on them, or the page is seen. The staging
    // loads the saved results once he can be shown them (noticeNewerResults). A page nobody sees
    // gets them plainly, and is shown the change when it is seen
    const folderShown = core.context.rootFolderId.value === finishedScan.rootFolderId
    const rowsStay =
      core.folderIsBeingScanned(finishedScan.rootFolderId) ||
      (folderShown && (core.context.matching.value || core.isSeen()))
    try {
      if (!rowsStay)
        core.context.showScanResults(finishedScan.rootFolderId, unmatchedResults, finishedAt)
    } catch (resultsError) {
      logger.debug('[libraryImport] Failed to apply the results of another browser:', resultsError)
      core.patchScan(jobExternalId, {
        status: 'failed',
        error: SCAN_END_UNREADABLE_MESSAGE,
        errorReason: LISTED_FAILURE_REASON,
        finishedAt,
      })
      return
    }
    core.patchScan(jobExternalId, {
      status: 'done',
      error: null,
      errorReason: null,
      finishedAt,
      itemCount: unmatchedResults.items.length,
    })
    if (rowsStay) core.noticeNewerResults()
  }

  core.askServerJobs = askServerJobs
  core.followElsewhereScans = _followElsewhereScans
  core.jobStartedElsewhere = jobStartedElsewhere
  core.finishElsewhereScan = finishWithResults
  onScopeDispose(() => {
    for (const stopFollowing of followers.values()) stopFollowing()
    followers.clear()
  })
}
