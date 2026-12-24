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
import {
  describeScanFailure,
  SCAN_CANCELED_ELSEWHERE,
  SCAN_CANCELED_HERE,
  SCAN_CANCELED_OTHER_TAB,
} from '@/utils/libraryImportScanFailure'
import { isActiveScanStatus, type LibraryImportScanTask } from '@/utils/libraryImportScanTask'

// What the results area of a folder shows. One function says it for the view's panels and for the
// staging of what changes, so what is staged is exactly what is shown
export type ResultsAreaKind =
  | 'none'
  | 'rows'
  | 'empty'
  | 'gone'
  | 'failed'
  | 'canceled'
  | 'scanning'

export interface ResultsAreaState {
  kind: ResultsAreaKind
  // The scan behind a scanning, failed or canceled area (null otherwise)
  scanId: string | null
  // When the scan behind rows, or an all-files-matched area, finished (ms since the epoch)
  at: number | null
}

// Results the staging is about to put in the rows (or take out): the state the area will show
export type PendingResultsChange =
  | { change: 'load'; at: number; itemCount: number | null }
  | { change: 'clear' }

export interface ResultsAreaInputs {
  folderId: number
  rowCount: number
  resultsLoaded: boolean
  // When the scan the rows come from finished
  rowsScannedAt: string | null
  // The folder whose rows were cleared because the server has no results for it
  goneFolderId: number | null
  // This browser's current scan, whatever its folder
  ownScan: LibraryImportScanTask | null
  // The scans of the session, newest started first (the first of the folder is its latest)
  scans: readonly LibraryImportScanTask[]
  pending: PendingResultsChange | null
}

// The server's states for a scan whose results are gone
const RESULTS_GONE_STATUSES = ['expired']

const parsedTime = (isoString: string | null | undefined): number | null => {
  const time = Date.parse(isoString ?? '')
  return Number.isNaN(time) ? null : time
}

export function resultsAreaOf(inputs: ResultsAreaInputs): ResultsAreaState {
  const { folderId, rowCount, scans } = inputs
  const ofFolder = scans.filter((scan) => scan.rootFolderId === folderId)
  const latest = ofFolder[0]
  const ownScanning =
    inputs.ownScan?.rootFolderId === folderId && isActiveScanStatus(inputs.ownScan.status)
  const scanning = ownScanning
    ? inputs.ownScan
    : ofFolder.find((scan) => scan.startedElsewhere && isActiveScanStatus(scan.status))
  if (scanning) return { kind: 'scanning', scanId: scanning.jobExternalId, at: null }
  if (latest?.status === 'failed' || latest?.status === 'canceled')
    return { kind: latest.status, scanId: latest.jobExternalId, at: null }
  if (inputs.pending?.change === 'clear') return { kind: 'gone', scanId: null, at: null }
  if (inputs.pending) {
    const kind = inputs.pending.itemCount === 0 ? 'empty' : 'rows'
    return { kind, scanId: null, at: inputs.pending.at }
  }
  const resultsGone =
    (!!latest && RESULTS_GONE_STATUSES.includes(latest.status) && rowCount === 0) ||
    inputs.goneFolderId === folderId
  if (resultsGone) return { kind: 'gone', scanId: null, at: null }
  // A past scan that found nothing is a result too
  const foundNothing = latest?.status === 'done' && latest.itemCount === 0
  if (rowCount > 0) return { kind: 'rows', scanId: null, at: parsedTime(inputs.rowsScannedAt) }
  if (!inputs.resultsLoaded && !foundNothing) return { kind: 'none', scanId: null, at: null }
  const at = foundNothing ? parsedTime(latest.finishedAt) : parsedTime(inputs.rowsScannedAt)
  return { kind: 'empty', scanId: null, at }
}

export function sameResultsArea(
  left: ResultsAreaState | null | undefined,
  right: ResultsAreaState | null | undefined,
): boolean {
  return (
    !!left &&
    !!right &&
    left.kind === right.kind &&
    left.scanId === right.scanId &&
    left.at === right.at
  )
}

function scanBehind(state: ResultsAreaState, scans: readonly LibraryImportScanTask[]) {
  return scans.find((scan) => scan.jobExternalId === state.scanId)
}

// Whether the user did what the state shows: the scan behind it is this browser's own (any tab), its
// end or its cancel. Results gone are the server's doing; nothing shown is nobody's
export function isOwnResultsArea(
  state: ResultsAreaState,
  scans: readonly LibraryImportScanTask[],
): boolean {
  if (state.kind === 'none') return true
  if (state.kind === 'gone') return false
  if (state.kind === 'rows' || state.kind === 'empty')
    return scans.some(
      (scan) =>
        !scan.startedElsewhere &&
        scan.status === 'done' &&
        state.at !== null &&
        parsedTime(scan.finishedAt) === state.at,
    )
  const scan = scanBehind(state, scans)
  if (!scan) return false
  // The user canceled it himself, from this browser, whoever started the scan
  if (state.kind === 'canceled' && scan.errorReason === SCAN_CANCELED_HERE) return true
  if (scan.startedElsewhere) return false
  // Canceled from another browser or another tab, though the scan is this browser's
  return !(
    state.kind === 'canceled' &&
    (scan.errorReason === SCAN_CANCELED_ELSEWHERE || scan.errorReason === SCAN_CANCELED_OTHER_TAB)
  )
}

// A scan of another browser that is not news: it still waits behind another job, or it was found
// running when the page opened (the user opened the page to see it)
export function isWaitingElsewhere(
  state: ResultsAreaState,
  scans: readonly LibraryImportScanTask[],
): boolean {
  if (state.kind !== 'scanning') return false
  const scan = scanBehind(state, scans)
  return !!scan?.startedElsewhere && (scan.status === 'queued' || scan.foundAtOpenActive === true)
}

// A line of the results area, over its wheel or on its reveal, and the icon it comes with
export interface ResultsLine {
  text: string
  tone: 'success' | 'warning'
}

// What the wheel says while a scan of the folder runs: whose scan it is
export function scanningLine(
  scan: Pick<LibraryImportScanTask, 'startedElsewhere' | 'joined'> | undefined,
  folderName: string,
): string | null {
  if (!scan) return null
  if (scan.startedElsewhere) return `Another browser is scanning ${folderName}…`
  if (scan.joined) return `Following the scan another browser started on ${folderName}…`
  return `Scanning ${folderName}…`
}

// The reason describeScanFailure gives a scan that failed for no known reason
const GENERIC_FAILURE_REASON = 'Scan failed'

const unmatchedFiles = (count: number) => `${count} unmatched ${count === 1 ? 'file' : 'files'}`

// What the reveal says when the area comes to this state, and whose doing it is (null: nothing to
// say). The rows shown are counted by rowCount
export function resultsAreaReveal(
  state: ResultsAreaState,
  folderName: string,
  scans: readonly LibraryImportScanTask[],
  rowCount: number,
): ResultsLine | null {
  const own = isOwnResultsArea(state, scans)
  switch (state.kind) {
    case 'rows':
      return {
        tone: 'success',
        text: own
          ? `Found ${unmatchedFiles(rowCount)}`
          : `Newer scan results from another browser: ${unmatchedFiles(rowCount)}`,
      }
    case 'empty':
      return {
        tone: 'success',
        text: own
          ? 'All files are in your library'
          : 'All files are in your library, says a newer scan from another browser',
      }
    case 'gone':
      return {
        tone: 'warning',
        text: 'Results no longer available: the server no longer has them',
      }
    case 'canceled': {
      if (own) return { tone: 'warning', text: 'Scan canceled' }
      const fromAnotherTab = scanBehind(state, scans)?.errorReason === SCAN_CANCELED_OTHER_TAB
      return {
        tone: 'warning',
        text: fromAnotherTab ? 'Canceled from another tab' : 'Canceled from another browser',
      }
    }
    case 'failed': {
      const scan = scanBehind(state, scans)
      const reason = scan ? describeScanFailure(scan).reason : GENERIC_FAILURE_REASON
      // The generic reason says nothing more than the line itself: not repeated after it
      const why = reason === GENERIC_FAILURE_REASON ? '' : `: ${reason}`
      return {
        tone: 'warning',
        text: own ? `Scan failed${why}` : `A scan from another browser failed${why}`,
      }
    }
    default:
      return null
  }
}

// What the reveal says when one scan ends (a window on that scan alone, like the scan-running
// modal): how it ended, said like the results area says it. Null for a scan that is not over
export function scanEndReveal(scan: LibraryImportScanTask, folderName: string): ResultsLine | null {
  if (isActiveScanStatus(scan.status)) return null
  const finishedAt = parsedTime(scan.finishedAt)
  let state: ResultsAreaState
  if (scan.status === 'done')
    state = { kind: scan.itemCount === 0 ? 'empty' : 'rows', scanId: null, at: finishedAt }
  else if (scan.status === 'failed' || scan.status === 'canceled')
    state = { kind: scan.status, scanId: scan.jobExternalId, at: null }
  else state = { kind: 'gone', scanId: null, at: null }
  return resultsAreaReveal(state, folderName, [scan], scan.itemCount ?? 0)
}

// What the reveal says when the user shows a folder and its results are loaded: what the folder holds
// (null while a scan runs: the wheel says it). A folder's own state is said neutrally; why it is in
// that state (a scan of another browser, a failure) is said when it changed since the user saw it
export function folderLoadedReveal(
  state: ResultsAreaState,
  folderName: string,
  scans: readonly LibraryImportScanTask[],
  rowCount: number,
): ResultsLine | null {
  switch (state.kind) {
    case 'rows':
      return { tone: 'success', text: unmatchedFiles(rowCount) }
    case 'empty':
      return { tone: 'success', text: 'All files are in your library' }
    case 'none':
      return { tone: 'success', text: 'No scan results yet' }
    default:
      return resultsAreaReveal(state, folderName, scans, rowCount)
  }
}
