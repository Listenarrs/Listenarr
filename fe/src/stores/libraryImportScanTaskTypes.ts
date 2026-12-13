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
import type { ComputedRef, Ref } from 'vue'
import type { StagedChange } from '@/stores/libraryImportResultsStaging'
import type { UnmatchedScanJobChangedPayload } from '@/services/signalr'
import type { UnmatchedFilesResponse } from '@/types'
import type { ResultsAreaState } from '@/utils/libraryImportResultsArea'
import type { LibraryImportScanTask } from '@/utils/libraryImportScanTask'

// What the scans need from the store: the folder it shows, and showing a folder or its results
export interface ScanTaskContext {
  rootFolderId: Ref<number | null>
  resultsLoaded: Ref<boolean>
  // Start Matching is running on the rows shown
  matching: Ref<boolean>
  // The rows shown are not empty
  hasRows: Ref<boolean>
  // The user's showing of a folder (opening the page, switching) waits for its saved results
  folderLoading: Ref<boolean>
  // How many rows are shown
  rowCount: Ref<number>
  // When the scan the rows shown come from finished
  lastScannedAt: Ref<string | null>
  // The folder whose saved results were loaded (or none was found): its results area is known
  loadedFolderId: Ref<number | null>
  // Shows a folder (its rows cleared when it is another one): the load number it gives
  showFolder: (folderId: number) => number
  // Shows a folder and loads its saved results
  loadFolder: (folderId: number) => Promise<void>
  // Empties the rows of the folder shown: the server has no results for it (matches made stay
  // saved in the browser)
  clearResults: (folderId: number) => void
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
  // The user logged out of the app (the page stays open): nothing is asked of the server and no job is
  // followed until the next login
  signedOut: boolean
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
  // The start steps (libraryImportScanStarts): a start sent, a starting scan asked about, a start waited for
  resumeStartingScan: () => void
  retryStartLater: (startingScanTask: LibraryImportScanTask) => void
  sendPendingCancels: () => void
  // Asks the server about the done scans of a folder (a new job of it just started)
  askFolderDoneScans: (folderId: number) => void
  listenToServer: () => void
  // The scans other browsers started (libraryImportScanElsewhere): the server's jobs listed and merged into
  // the history (foundAtOpen: the page just opened, so what it finds is not news), the active ones
  // followed, and the results of one that completed written to the rows when its folder is shown
  askServerJobs: (options?: { foundAtOpen?: boolean }) => Promise<Set<string> | null>
  followElsewhereScans: () => void
  // The server says a job of another browser was created or started: listed at once, or moved from
  // queued to running
  jobStartedElsewhere: (change: UnmatchedScanJobChangedPayload) => Promise<void>
  finishElsewhereScan: (jobExternalId: string, unmatchedResults: UnmatchedFilesResponse) => void
  // Under the lock, the scans synced: a scan of another browser may have finished after the rows
  // shown (libraryImportResultsStaging)
  noticeNewerResults: () => void
  // Results of the folder shown to put in the rows or take out, once Start Matching is done and the
  // user was shown the change (libraryImportResultsStaging)
  stageResultsChange: (change: StagedChange) => void
  // The server's results of the folder shown asked, and the rows made to match them
  // (libraryImportResultsGone)
  recheckShownFolder: (options?: { replaced?: boolean }) => Promise<void>
  // What the user last saw of a folder's results area in this tab, and remembering it (libraryImportSeenResults)
  seenArea: (folderId: number) => ResultsAreaState | null
  rememberArea: (folderId: number, state: ResultsAreaState) => void
  // Library Import is open in a tab that is visible
  isSeen: () => boolean
  saveHistory: (
    historyToSave: LibraryImportScanTask[],
    currentScanTask?: LibraryImportScanTask | null,
  ) => void
}
