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
import type { UnmatchedFilesResponse } from '@/types'
import type { LibraryImportScanTask } from '@/utils/libraryImportScanTask'

// What the scans need from the store: the folder it shows, and showing a folder or its results
export interface ScanTaskContext {
  rootFolderId: Ref<number | null>
  resultsLoaded: Ref<boolean>
  // Start Matching is running on the rows shown
  matching: Ref<boolean>
  // The rows shown are not empty
  hasRows: Ref<boolean>
  // When the scan the rows shown come from finished
  lastScannedAt: Ref<string | null>
  // Shows a folder (its rows cleared when it is another one): the load number it gives
  showFolder: (folderId: number) => number
  // Shows a folder and loads its saved results
  loadFolder: (folderId: number) => Promise<void>
  // Writes a scan's results to the rows, when its folder is the one shown
  // Empties the rows of the folder shown: the server has no results for it (matches made stay
  // saved in the browser)
  clearResults: (folderId: number) => void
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
  // Under the lock, the scans synced: a scan of another browser may have finished after the rows
  // shown (modules/newerResults)
  noticeNewerResults: () => void
  // The saved results of the folder shown replace the rows now (a visible page fades them out
  // first: modules/newerResults)
  showNewerResults: (folderId: number) => void
  // The rows fade out, replaceRows changes them and gives the toast's text (null: nothing changed)
  playRefresh: (folderId: number, replaceRows: () => Promise<string | null>) => Promise<void>
  // The server's results of the folder shown asked, and the rows made to match them
  // (modules/resultsGone)
  recheckShownFolder: () => Promise<void>
  // The user sees a folder whose rows were cleared while he did not see the page: told once
  announceClearedUnseen: (folderId: number) => void
  // The rows are shown again as newer results (loading, fade, toast), for results the user did not
  // see arrive
  replayNewerResults: (folderId: number) => Promise<void>
  // The user saw these results: the folder's rows as they are now
  rememberSeenResults: (folderId: number) => void
  // Library Import is open in a tab that is visible (modules/seenResults)
  isSeen: () => boolean
  saveHistory: (
    historyToSave: LibraryImportScanTask[],
    currentScanTask?: LibraryImportScanTask | null,
  ) => void
}
