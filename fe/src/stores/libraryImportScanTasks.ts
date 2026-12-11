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
import { installScanCancels } from '@/stores/libraryImportScanCancels'
import { installScanChecks } from '@/stores/libraryImportScanChecks'
import { installScanHistory } from '@/stores/libraryImportScanHistory'
import { installScanStarts } from '@/stores/libraryImportScanStarts'
import { computed, type ComputedRef, onScopeDispose, ref, type Ref } from 'vue'
import { followUnmatchedScanJob } from '@/services/unmatchedScanJob'
import { useRootFoldersStore } from '@/stores/rootFolders'
import type { UnmatchedFilesResponse } from '@/types'
import { SCAN_CANCELED_ELSEWHERE } from '@/utils/libraryImportScanFailure'
import { replacesEarlierScans } from '@/utils/libraryImportScanStaleness'
import {
  loadScanHistory,
  loadScanTask,
  saveScanTask,
  withScanStateLock,
} from '@/utils/libraryImportScanStorage'
import {
  type LibraryImportScanTask,
  SCAN_END_UNREADABLE_MESSAGE,
} from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'

// What the scans need from the store: the folder it shows, and showing a folder or its results
export interface ScanTaskContext {
  rootFolderId: Ref<number | null>
  resultsLoaded: Ref<boolean>
  // Shows a folder (its rows cleared when it is another one): the load number it gives
  showFolder: (folderId: number) => number
  // Shows a folder and loads its saved results
  loadFolder: (folderId: number) => Promise<void>
  // Writes a scan's results to the rows, when its folder is the one shown
  showScanResults: (
    folderId: number,
    unmatchedResults: UnmatchedFilesResponse,
    finishedAt: string,
  ) => void
}

// What the scan modules share: the state, and each one's functions the others call
export interface ScanTaskCore {
  context: ScanTaskContext
  scanTask: Ref<LibraryImportScanTask | null>
  scanHistory: Ref<LibraryImportScanTask[]>
  scanTaskActive: ComputedRef<boolean>
  // Only the latest scan may write its task: what a tab still has on its way for an earlier one is
  // ignored
  scanSequence: number
  stopFollowingScan: (() => void) | null
  // The store disposed (tests, hot reload): nothing it set up keeps running, and what it still has
  // on its way (a start, a check) arms nothing more
  disposed: boolean
  syncSharedState: () => void
  setTask: (scanTaskToSave: LibraryImportScanTask) => void
  patchScan: (jobExternalId: string, patch: Partial<LibraryImportScanTask>) => void
  updateScan: (jobExternalId: string, patch: Partial<LibraryImportScanTask>) => Promise<void>
  endTask: (
    status: 'failed' | 'canceled',
    error?: string | null,
    errorReason?: string | null,
    endDetails?: Pick<LibraryImportScanTask, 'neverReachedServer' | 'cancelUnconfirmed'>,
  ) => void
  applyScanResults: (unmatchedResults: UnmatchedFilesResponse) => void
  scanOf: (jobExternalId: string) => LibraryImportScanTask | undefined
  clearTask: () => void
  followScan: (scanSequence: number, jobExternalId: string) => void
  folderLabels: (folderId: number) => Pick<LibraryImportScanTask, 'folderName' | 'folderPath'>
  resumeStartingScan: () => void
  retryStartLater: (startingScanTask: LibraryImportScanTask) => void
  sendCancel: (jobExternalId: string) => Promise<void>
  sendUnconfirmedCancels: () => void
  armExpiryTimer: () => void
  expireDueScans: () => void
  listenToServer: () => void
  saveHistory: (
    historyToSave: LibraryImportScanTask[],
    currentScanTask?: LibraryImportScanTask | null,
  ) => void
  eraseScans: (jobExternalIds: string[]) => void
}

// The Library Import scans of this browser (shared by its tabs), for the libraryImport store: started,
// followed, canceled, kept in step with the server, and their history. Split over a few modules that
// share one core
export function createScanTasks(context: ScanTaskContext) {
  const { rootFolderId, resultsLoaded, loadFolder, showScanResults } = context

  // One scan runs at a time. It belongs to the folder it was started on, whatever folder the page
  // shows meanwhile: its results are written to that folder's rows only, and only while it is shown
  // (the server keeps them for when it is shown again)
  const scanTask = ref<LibraryImportScanTask | null>(null)

  // The scans that came before it, newest first (each one ended: one scan runs at a time)
  const scanHistory = ref<LibraryImportScanTask[]>([])

  const scanTaskActive = computed(
    () => scanTask.value?.status === 'starting' || scanTask.value?.status === 'running',
  )

  const scanStatus = computed<'idle' | 'scanning' | 'done'>(() => {
    if (scanTaskActive.value && scanTask.value?.rootFolderId === rootFolderId.value)
      return 'scanning'
    return resultsLoaded.value ? 'done' : 'idle'
  })

  // The scans as every tab of the browser has them now: another tab may have started, ended,
  // canceled or erased one. This tab follows the current scan, whichever tab started it, and stops
  // following one another tab ended
  function _syncSharedState() {
    const savedScanTask = loadScanTask()
    // One entry per scan: the current one is never also in the history
    scanHistory.value = loadScanHistory().filter(
      (historyScanTask) => historyScanTask.jobExternalId !== savedScanTask?.jobExternalId,
    )
    const shownScanTask = scanTask.value
    if (savedScanTask?.jobExternalId !== shownScanTask?.jobExternalId) {
      // Another scan is the current one now (or none): what this tab still has on its way for the
      // previous one is ignored
      core.stopFollowingScan?.()
      core.stopFollowingScan = null
      const scanSequence = ++core.scanSequence
      scanTask.value = savedScanTask
      // A scan of the folder shown already done (this tab missed the steps in between): its
      // results loaded
      if (
        shownScanTask &&
        savedScanTask?.status === 'done' &&
        rootFolderId.value === savedScanTask.rootFolderId
      )
        void loadFolder(savedScanTask.rootFolderId)
      if (savedScanTask?.status === 'running')
        _followScan(scanSequence, savedScanTask.jobExternalId)
      // Its start on its way from another tab, which may close before the answer: picked up here
      // if it is still starting in a few seconds
      else if (savedScanTask?.status === 'starting') core.retryStartLater(savedScanTask)
    } else if (savedScanTask && shownScanTask) {
      scanTask.value = savedScanTask
      const wasActive = shownScanTask.status === 'starting' || shownScanTask.status === 'running'
      // Its start answered in another tab: followed here too
      if (savedScanTask.status === 'running' && !core.stopFollowingScan)
        _followScan(core.scanSequence, savedScanTask.jobExternalId)
      if (wasActive && !scanTaskActive.value) {
        // Ended in another tab: as it ended there. What this tab still has on its way for it (its
        // start, a check) is ignored
        ++core.scanSequence
        core.stopFollowingScan?.()
        core.stopFollowingScan = null
      }
      // Done in another tab (it ended there, or its cancel came too late): its results loaded when
      // its folder is shown
      if (
        savedScanTask.status === 'done' &&
        shownScanTask.status !== 'done' &&
        rootFolderId.value === savedScanTask.rootFolderId
      )
        void loadFolder(savedScanTask.rootFolderId)
    }
    core.armExpiryTimer()
  }

  // A change of a kept scan from an answer of the server: under the lock, on the scans read fresh,
  // and only to a scan still kept (another tab may have replaced or erased it meanwhile)
  function _updateScan(jobExternalId: string, patch: Partial<LibraryImportScanTask>) {
    return withScanStateLock(() => {
      _syncSharedState()
      _patchScan(jobExternalId, patch)
    })
  }

  // Under the lock, on the scans read fresh
  function _patchScan(jobExternalId: string, patch: Partial<LibraryImportScanTask>) {
    if (scanTask.value?.jobExternalId === jobExternalId) {
      _setTask({ ...scanTask.value, ...patch })
      return
    }
    if (
      scanHistory.value.some((historyScanTask) => historyScanTask.jobExternalId === jobExternalId)
    )
      core.saveHistory(
        scanHistory.value.map((historyScanTask) =>
          historyScanTask.jobExternalId === jobExternalId
            ? { ...historyScanTask, ...patch }
            : historyScanTask,
        ),
      )
  }

  // One follower at a time: a scan followed again (its start answered here and in another tab) stops
  // the previous one
  function _followScan(scanSequence: number, jobExternalId: string) {
    if (core.disposed) return
    core.stopFollowingScan?.()
    core.stopFollowingScan = followUnmatchedScanJob(jobExternalId, (scanOutcome) => {
      if (scanSequence !== core.scanSequence) return
      // Applied under the lock, from the scans read fresh: another tab may have ended it first (a
      // cancel there is this browser's), and its ending stands. The follower stays set until then,
      // so a change heard meanwhile doesn't start a second one
      void withScanStateLock(() => {
        _syncSharedState()
        if (scanSequence !== core.scanSequence) return
        if (scanTask.value?.jobExternalId !== jobExternalId || !scanTaskActive.value) return
        core.stopFollowingScan = null
        if (scanOutcome.kind === 'completed') _applyScanResults(scanOutcome.response)
        else if (scanOutcome.kind === 'failed')
          _endTask('failed', scanOutcome.error, scanOutcome.reason)
        // Canceled, and not by this browser (its own cancel stops following first)
        else _endTask('canceled', null, SCAN_CANCELED_ELSEWHERE)
      }).catch((followError) => {
        // An answer the page can't read: the scan ends failed, rather than running for good
        logger.debug('[libraryImport] Failed to apply how the scan ended:', followError)
        void withScanStateLock(() => {
          _syncSharedState()
          if (scanTask.value?.jobExternalId !== jobExternalId || !scanTaskActive.value) return
          _endTask('failed', SCAN_END_UNREADABLE_MESSAGE, 'scan-failed')
        })
      })
    })
  }

  // The rows first: an answer they can't be built from throws before the scan is saved done (it
  // ends failed instead, never done without rows)
  function _applyScanResults(unmatchedResults: UnmatchedFilesResponse) {
    const finishedScanTask = scanTask.value!
    const finishedAt = unmatchedResults.completedAt ?? new Date().toISOString()
    const itemCount = unmatchedResults.items.length
    showScanResults(finishedScanTask.rootFolderId, unmatchedResults, finishedAt)
    _setTask({
      ...finishedScanTask,
      status: 'done',
      // A cancel that came too late: done, not canceled
      error: null,
      errorReason: null,
      finishedAt,
      itemCount,
      resultsExpireAt: unmatchedResults.expiresAt ?? null,
    })
  }

  function _endTask(
    status: 'failed' | 'canceled',
    error: string | null = null,
    errorReason: string | null = null,
    endDetails: Pick<LibraryImportScanTask, 'neverReachedServer' | 'cancelUnconfirmed'> = {},
  ) {
    if (!scanTask.value) return
    _setTask({
      ...scanTask.value,
      ...endDetails,
      status,
      error,
      errorReason,
      finishedAt: new Date().toISOString(),
    })
  }

  // How a scan names its folder (kept: the folder may be renamed or removed later)
  function _folderLabels(
    folderId: number,
  ): Pick<LibraryImportScanTask, 'folderName' | 'folderPath'> {
    const folder = useRootFoldersStore().folders.find((rootFolder) => rootFolder.id === folderId)
    return {
      folderName: folder ? folder.name || folder.path : null,
      folderPath: folder ? folder.path : null,
    }
  }

  // A scan kept in this browser, current or earlier, by its external id
  function _scanOf(jobExternalId: string): LibraryImportScanTask | undefined {
    return [...(scanTask.value ? [scanTask.value] : []), ...scanHistory.value].find(
      (keptScanTask) => keptScanTask.jobExternalId === jobExternalId,
    )
  }

  // The current scan erased: none until the next one
  function _clearTask() {
    scanTask.value = null
    saveScanTask(null)
    core.armExpiryTimer()
  }

  function _setTask(scanTaskToSave: LibraryImportScanTask) {
    // The server has it now (its start answered, or joined; its cancel answered): it replaces the
    // earlier scans of its folder from now on
    const startAnswered =
      !!scanTask.value &&
      !replacesEarlierScans(scanTask.value) &&
      replacesEarlierScans(scanTaskToSave)
    scanTask.value = scanTaskToSave
    saveScanTask(scanTaskToSave)
    if (startAnswered) core.saveHistory(scanHistory.value)
    core.armExpiryTimer()
  }

  const core = {
    context,
    scanTask,
    scanHistory,
    scanTaskActive,
    scanSequence: 0,
    stopFollowingScan: null,
    disposed: false,
  } as ScanTaskCore
  core.syncSharedState = _syncSharedState
  core.setTask = _setTask
  core.patchScan = _patchScan
  core.updateScan = _updateScan
  core.endTask = _endTask
  core.applyScanResults = _applyScanResults
  core.scanOf = _scanOf
  core.clearTask = _clearTask
  core.followScan = _followScan
  core.folderLabels = _folderLabels
  onScopeDispose(() => {
    core.disposed = true
    core.stopFollowingScan?.()
    core.stopFollowingScan = null
  })

  return {
    scanTask,
    scanHistory,
    scanTaskActive,
    scanStatus,
    ...installScanStarts(core),
    ...installScanCancels(core),
    ...installScanChecks(core),
    ...installScanHistory(core),
  }
}
