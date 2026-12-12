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
import { installScanElsewhere } from '@/stores/libraryImportScanElsewhere'
import { installScanHistory } from '@/stores/libraryImportScanHistory'
import { installScanStarts } from '@/stores/libraryImportScanStarts'
import { computed, type ComputedRef, onScopeDispose, ref, type Ref } from 'vue'
import { followUnmatchedScanJob } from '@/services/unmatchedScanJob'
import { useRootFoldersStore } from '@/stores/rootFolders'
import type { UnmatchedFilesResponse } from '@/types'
import { type ScanServerState, endedScanPatch } from '@/utils/libraryImportScanServerState'
import { announceSettledScan } from '@/utils/libraryImportScanNotices'
import {
  loadScanHistory,
  loadScanTask,
  saveScanTask,
  withScanStateLock,
} from '@/utils/libraryImportScanStorage'
import {
  isActiveScanStatus,
  isFollowedScanStatus,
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
  // The scan this tab's own start answer put in waiting (see waitingAnsweredFor below)
  waitingAnsweredFor: Ref<string | null>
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
  // Ends the current scan failed or canceled by the page's own verdict (details: more of the task)
  endTask: (
    status: 'failed' | 'canceled',
    error?: string | null,
    errorReason?: string | null,
    details?: Partial<LibraryImportScanTask>,
  ) => void
  applyScanResults: (
    unmatchedResults: UnmatchedFilesResponse,
    details?: Partial<LibraryImportScanTask>,
  ) => void
  scanOf: (jobExternalId: string) => LibraryImportScanTask | undefined
  clearTask: () => void
  followScan: (jobExternalId: string) => void
  // Whether the scan (the current one unless given) is an active scan of the folder: its rows are
  // not reloaded meanwhile, they stay until the scan ends
  folderIsBeingScanned: (folderId: number, task?: LibraryImportScanTask | null) => boolean
  folderLabels: (folderId: number) => Pick<LibraryImportScanTask, 'folderName' | 'folderPath'>
  // The start steps (modules/starts): a start sent, a starting scan asked about, a start waited for
  sendStart: (scanSequence: number, startingScanTask: LibraryImportScanTask) => Promise<void>
  resumeStartingScan: () => void
  retryStartLater: (startingScanTask: LibraryImportScanTask) => void
  sendPendingCancels: () => void
  armExpiryTimer: () => void
  // Asks the server about the done scans of a folder (a new job of it just started)
  askFolderDoneScans: (folderId: number) => void
  listenToServer: () => void
  // The scans other browsers started (modules/elsewhere): the server's jobs listed and merged into
  // the history (foundAtOpen: the page just opened, so what it finds is not news), the active ones
  // followed, and the results of one that completed written to the rows when its folder is shown
  askServerJobs: (options?: { foundAtOpen?: boolean }) => Promise<void>
  followElsewhereScans: () => void
  finishElsewhereScan: (jobExternalId: string, unmatchedResults: UnmatchedFilesResponse) => void
  saveHistory: (
    historyToSave: LibraryImportScanTask[],
    currentScanTask?: LibraryImportScanTask | null,
  ) => void
}

// The scans of this browser (shared by its tabs), for the libraryImport store: started, followed,
// canceled, kept in step with the server, and their history. Split over a few modules that share
// one core
export function createScanTasks(context: ScanTaskContext) {
  const { rootFolderId, resultsLoaded, loadFolder, showScanResults } = context

  // One scan runs at a time. It belongs to the folder it was started on, whatever folder the page
  // shows meanwhile: its results are written to that folder's rows only, and only while it is shown
  // (the server keeps them for when it is shown again)
  const scanTask = ref<LibraryImportScanTask | null>(null)

  // The scans that came before it, newest first (each one ended: one scan runs at a time)
  const scanHistory = ref<LibraryImportScanTask[]>([])

  const scanTaskActive = computed(() => isActiveScanStatus(scanTask.value?.status))

  // The scan this tab's own start answer put in waiting for the user (joined or queued): only this
  // tab tells the user so beyond the page itself (a toast, once). Never saved: another tab, or this
  // one after a reload, finds the scan waiting without having been the one answered
  const waitingAnsweredFor = ref<string | null>(null)

  // Another browser's scan of the folder shown is running (or being canceled): the folder reads
  // "Scanning…" like a joined scan, though the scan is in the history, not the page's current one
  const elsewhereScanning = computed(() =>
    scanHistory.value.some(
      (historyScanTask) =>
        historyScanTask.startedElsewhere &&
        historyScanTask.rootFolderId === rootFolderId.value &&
        isActiveScanStatus(historyScanTask.status),
    ),
  )

  const scanStatus = computed<'idle' | 'scanning' | 'done'>(() => {
    if (scanTaskActive.value && scanTask.value?.rootFolderId === rootFolderId.value)
      return 'scanning'
    if (elsewhereScanning.value) return 'scanning'
    return resultsLoaded.value ? 'done' : 'idle'
  })

  // The scans as every tab of the browser has them now: another tab may have started, ended,
  // canceled or erased one. This tab follows the current scan, whichever tab started it, and stops
  // following one another tab ended
  function _syncSharedState() {
    const savedScanTask = loadScanTask()
    // The scans this tab had as done, to see which another tab found replaced meanwhile
    const doneJobExternalIds = new Set(
      [scanTask.value, ...scanHistory.value]
        .filter((keptScanTask) => keptScanTask?.status === 'done')
        .map((keptScanTask) => keptScanTask!.jobExternalId),
    )
    // One entry per scan: the current one is never also in the history
    scanHistory.value = loadScanHistory().filter(
      (historyScanTask) => historyScanTask.jobExternalId !== savedScanTask?.jobExternalId,
    )
    // Only the tab that heard the server say it reloads the folder otherwise: the others show its
    // older rows until they hear it here
    for (const keptScanTask of [savedScanTask, ...scanHistory.value])
      if (
        keptScanTask?.status === 'replaced' &&
        doneJobExternalIds.has(keptScanTask.jobExternalId) &&
        rootFolderId.value === keptScanTask.rootFolderId &&
        !core.folderIsBeingScanned(keptScanTask.rootFolderId, savedScanTask)
      )
        void loadFolder(keptScanTask.rootFolderId)
    const shownScanTask = scanTask.value
    if (savedScanTask?.jobExternalId !== shownScanTask?.jobExternalId) {
      // Another scan is the current one now (or none): what this tab still has on its way for the
      // previous one is ignored
      core.stopFollowingScan?.()
      core.stopFollowingScan = null
      ++core.scanSequence
      scanTask.value = savedScanTask
      // A scan of the folder shown already done (this tab missed the steps in between): its
      // results loaded
      if (
        shownScanTask &&
        savedScanTask?.status === 'done' &&
        rootFolderId.value === savedScanTask.rootFolderId
      )
        void loadFolder(savedScanTask.rootFolderId)
      if (isFollowedScanStatus(savedScanTask?.status)) _followScan(savedScanTask!.jobExternalId)
      // Its start on its way from another tab, which may close before the answer: picked up here
      // if it is still starting in a few seconds
      else if (savedScanTask?.status === 'starting') core.retryStartLater(savedScanTask)
    } else if (savedScanTask && shownScanTask) {
      scanTask.value = savedScanTask
      // Its start answered in another tab: followed here too
      if (isFollowedScanStatus(savedScanTask.status) && !core.stopFollowingScan)
        _followScan(savedScanTask.jobExternalId)
      // Over in another tab, or its cancel on its way from there (the server's state is for that
      // tab's cancel to say): not followed here any more
      if (core.stopFollowingScan && !isFollowedScanStatus(savedScanTask.status)) {
        core.stopFollowingScan()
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
    core.followElsewhereScans()
    core.armExpiryTimer()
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
  function _followScan(jobExternalId: string) {
    if (core.disposed) return
    core.stopFollowingScan?.()
    core.stopFollowingScan = followUnmatchedScanJob(jobExternalId, (scanState) => {
      // Applied under the lock, from the scans read fresh: another tab may have ended it first (a
      // cancel there is this browser's), and its ending stands. The follower stays set until then,
      // so a change heard meanwhile doesn't start a second one
      void withScanStateLock(() => _applyFollowedState(jobExternalId, scanState))
        .then((ownStart) => {
          if (ownStart && !core.disposed)
            void core.sendStart(ownStart.scanSequence, ownStart.startingScanTask)
        })
        .catch((followError) => {
          // An answer the page can't read: the scan ends failed, rather than running for good
          logger.debug('[libraryImport] Failed to apply how the scan ended:', followError)
          // Not by a store gone: the scan is another tab's to follow
          if (core.disposed) return
          void withScanStateLock(() => {
            _syncSharedState()
            if (scanTask.value?.jobExternalId !== jobExternalId || !scanTaskActive.value) return
            _endTask('failed', SCAN_END_UNREADABLE_MESSAGE, 'scan-failed')
          })
        })
    })
  }

  // What a scan that waits for another job becomes when the job it follows moves on (read from the
  // server's states): the user did not decide, so the page settles it
  function _settleWaiting(
    waitingScanTask: LibraryImportScanTask,
    scanState: ScanServerState,
  ): { patch: Partial<LibraryImportScanTask>; startOwn: boolean } {
    const waiting = waitingScanTask.waitingForUser
    // Its own id (made at the click) is only for the page's own start: settled, it is not needed
    const settled = { waitingForUser: undefined, ownJobExternalId: undefined }
    if (!waiting) return { patch: {}, startOwn: false }
    if (scanState.kind === 'queued') {
      // The job ahead of a queued scan may change while it waits: the page names the current one.
      // A joined scan keeps naming the joined scan, which is what the user is asked about
      const { blockedBy } = scanState
      return {
        patch:
          waiting.reason === 'queued' && blockedBy
            ? { waitingForUser: { ...waiting, blockedBy } }
            : {},
        startOwn: false,
      }
    }
    if (waiting.reason === 'queued') {
      // Its turn came: the job ahead of it is over, and this one runs
      const started = scanState.kind === 'running' || scanState.kind === 'completed'
      return {
        patch: started ? { ...settled, resolvedAutomatically: 'started-after-wait' } : settled,
        startOwn: false,
      }
    }
    if (scanState.kind === 'running') return { patch: {}, startOwn: false }
    // The scan it joined: its results are this one's, or it ended without any (or the server no
    // longer knows it: it restarted) and the page starts its own scan, under the id made at the click
    if (scanState.kind === 'completed')
      return { patch: { ...settled, resolvedAutomatically: 'joined' }, startOwn: false }
    const endedWithoutResults =
      scanState.kind === 'failed' || scanState.kind === 'canceled' || scanState.kind === 'invalid'
    return {
      patch: settled,
      startOwn: endedWithoutResults && !!waitingScanTask.ownJobExternalId,
    }
  }

  // Under the lock: what a followed scan's state does to the scan. Gives the page's own start when
  // the scan it joined ended without results
  function _applyFollowedState(
    jobExternalId: string,
    scanState: ScanServerState,
  ): { scanSequence: number; startingScanTask: LibraryImportScanTask } | null {
    _syncSharedState()
    const followedScanTask = scanTask.value
    if (
      followedScanTask?.jobExternalId !== jobExternalId ||
      !isFollowedScanStatus(followedScanTask.status)
    )
      return null
    const ended = scanState.kind !== 'queued' && scanState.kind !== 'running'
    if (ended) core.stopFollowingScan = null
    const settling = _settleWaiting(followedScanTask, scanState)
    const resolution =
      settling.patch.resolvedAutomatically ??
      (settling.startOwn ? 'started-after-joined-scan-ended' : undefined)
    // Told once it did settle: results that cannot be read end the scan failed, not settled
    const announce = () => {
      if (resolution) announceSettledScan(followedScanTask.folderName, resolution, scanState.kind)
    }
    if (scanState.kind === 'queued' || scanState.kind === 'running') {
      _setTask({ ...followedScanTask, ...settling.patch, status: scanState.kind })
      announce()
      return null
    }
    if (settling.startOwn) {
      const ownScanSequence = ++core.scanSequence
      const startingScanTask: LibraryImportScanTask = {
        ...followedScanTask,
        ...settling.patch,
        jobExternalId: followedScanTask.ownJobExternalId!,
        ownJobExternalId: undefined,
        joined: undefined,
        resolvedAutomatically: 'started-after-joined-scan-ended',
        status: 'starting',
        startTries: 0,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        errorReason: null,
      }
      _setTask(startingScanTask)
      announce()
      return { scanSequence: ownScanSequence, startingScanTask }
    }
    if (scanState.kind === 'completed') _applyScanResults(scanState.response, settling.patch)
    else {
      const endedAt = new Date().toISOString()
      _setTask({
        ...followedScanTask,
        ...settling.patch,
        ...endedScanPatch(scanState, false, endedAt),
      })
    }
    announce()
    return null
  }

  // The rows first: an answer they can't be built from throws before the scan is saved done (it
  // ends failed instead, never done without rows)
  function _applyScanResults(
    unmatchedResults: UnmatchedFilesResponse,
    details: Partial<LibraryImportScanTask> = {},
  ) {
    const finishedScanTask = scanTask.value!
    const finishedAt = unmatchedResults.completedAt ?? new Date().toISOString()
    const itemCount = unmatchedResults.items.length
    showScanResults(finishedScanTask.rootFolderId, unmatchedResults, finishedAt)
    _setTask({
      ...finishedScanTask,
      ...details,
      status: 'done',
      error: null,
      errorReason: null,
      finishedAt,
      itemCount,
      expiresAt: unmatchedResults.expiresAt ?? null,
    })
  }

  function _endTask(
    status: 'failed' | 'canceled',
    error: string | null = null,
    errorReason: string | null = null,
    details: Partial<LibraryImportScanTask> = {},
  ) {
    if (!scanTask.value) return
    _setTask({
      ...scanTask.value,
      ...details,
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

  // A scan that is over waits for nobody, whichever way it ended: the flag is dropped here, where
  // every scan is set, so no end can leave a modal, a Jobs row or a history line waiting
  function _setTask(scanTaskToSave: LibraryImportScanTask) {
    const savedScanTask =
      scanTaskToSave.waitingForUser && !isActiveScanStatus(scanTaskToSave.status)
        ? { ...scanTaskToSave, waitingForUser: undefined }
        : scanTaskToSave
    scanTask.value = savedScanTask
    saveScanTask(savedScanTask)
    core.armExpiryTimer()
  }

  const core = {
    context,
    scanTask,
    scanHistory,
    scanTaskActive,
    waitingAnsweredFor,
    scanSequence: 0,
    stopFollowingScan: null,
    disposed: false,
  } as ScanTaskCore
  core.syncSharedState = _syncSharedState
  core.setTask = _setTask
  core.patchScan = _patchScan
  core.endTask = _endTask
  core.applyScanResults = _applyScanResults
  core.scanOf = _scanOf
  core.clearTask = _clearTask
  core.followScan = _followScan
  core.folderLabels = _folderLabels
  core.folderIsBeingScanned = (folderId, task = scanTask.value) =>
    task?.rootFolderId === folderId && isActiveScanStatus(task.status)
  onScopeDispose(() => {
    core.disposed = true
    core.stopFollowingScan?.()
    core.stopFollowingScan = null
  })

  installScanElsewhere(core)

  return {
    scanTask,
    scanHistory,
    scanTaskActive,
    scanStatus,
    elsewhereScanning,
    waitingAnsweredFor,
    ...installScanStarts(core),
    ...installScanCancels(core),
    ...installScanChecks(core),
    ...installScanHistory(core),
  }
}
