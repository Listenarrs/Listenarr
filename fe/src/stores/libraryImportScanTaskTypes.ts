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
import type { useScanJobsStore } from '@/stores/scanJobs'
import type { StagedChange } from '@/stores/libraryImportResultsStaging'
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

// What the scan modules share: the scans as views of the tab's scan model, and each module's functions
// the others call
export interface ScanTaskCore {
  context: ScanTaskContext
  // The tab's scan model: the scans as the server tells them, and the requests about them
  scanJobs: ReturnType<typeof useScanJobsStore>
  // This browser's current scan (started or joined by any of its tabs), and the other scans
  scanTask: ComputedRef<LibraryImportScanTask | null>
  scanHistory: ComputedRef<LibraryImportScanTask[]>
  // The store disposed (tests, hot reload): nothing it set up keeps running
  disposed: boolean
  // Whether the scan (the current one unless given) is an active scan of the folder: its rows are
  // not reloaded meanwhile, they stay until the scan ends
  folderIsBeingScanned: (folderId: number, task?: LibraryImportScanTask | null) => boolean
  folderLabels: (folderId: number) => Pick<LibraryImportScanTask, 'folderName' | 'folderPath'>
  // Results of the folder shown to put in the rows or take out, once Start Matching is done and the
  // user was shown the change (libraryImportResultsStaging)
  stageResultsChange: (change: StagedChange) => void
  // A scan of another tab or browser finished after the results shown (libraryImportResultsStaging)
  noticeNewerResults: () => void
  // The server's results of the folder shown asked, and the rows made to match them
  // (libraryImportResultsGone)
  recheckShownFolder: (options?: { replaced?: boolean }) => Promise<void>
  // What the user last saw of a folder's results area in this tab, and remembering it
  // (libraryImportSeenResults)
  seenArea: (folderId: number) => ResultsAreaState | null
  rememberArea: (folderId: number, state: ResultsAreaState) => void
  // Library Import is open in a tab that is visible
  isSeen: () => boolean
}
