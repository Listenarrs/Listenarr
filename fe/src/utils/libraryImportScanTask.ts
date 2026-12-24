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
// What a scan is, from the page's point of view: the server's state for its job (queued, running,
// done, failed, canceled, replaced, expired), or the page's own requests still waiting for an answer
// (starting, canceling).
export const SCAN_TASK_STATUSES = [
  // The page's start has not been answered yet
  'starting',
  // The server's Queued: another job is active ahead of it
  'queued',
  // The server's Processing
  'running',
  // The page's cancel has not been answered yet
  'canceling',
  // The server's Completed: its results are still the folder's latest, as far as the server says
  'done',
  // The server's Failed, or the page's own final verdict on its request: the start was refused, or
  // never answered (start-unanswered)
  'failed',
  // The server's Canceled
  'canceled',
  // The server's Replaced (replacedBy): a newer scan of the folder started, and its results took
  // this scan's place
  'replaced',
  // The server's Expired: the hour it keeps a finished job passed
  'expired',
] as const

export type ScanTaskStatus = (typeof SCAN_TASK_STATUSES)[number]

// Why a scan waits for the user: the job ahead of it in the queue (any folder) runs first. A start
// that joined the scan of its folder waits for nobody, it follows that scan. blockedBy is what the
// server said of the job ahead
export interface ScanWaitingForUser {
  reason: 'queued'
  blockedBy: { rootFolderPath: string; startedAt: string }
}

// A scan queued behind a scan that already ended (canceled or failed) while its worker is still inside
// it: nothing to ask the user, it runs on its own when the worker leaves
export interface ScanWaitingForStop {
  endedAs: 'canceled' | 'failed'
}

// What it says while it waits for the worker to leave that scan (the status line, the history)
export const waitingForStopNotice = (endedAs: ScanWaitingForStop['endedAs']) =>
  `Waiting for the ${endedAs} scan to stop`

// How a scan that waited for the job ahead of it settled by itself, for the page to tell the user
export type ScanResolvedAutomatically = 'started-after-wait'

export const SCAN_RESOLUTIONS: readonly ScanResolvedAutomatically[] = ['started-after-wait']

// A scan of one root folder, from its start to its end, as the page shows it: a view of the scans the
// server tells this tab (stores/libraryImportScanTasks)
export interface LibraryImportScanTask {
  // The UUID the page makes for the job when the scan starts and knows it by for good (start,
  // status, results, cancel, its events). For a scan this page's start joined, it is that scan's id.
  jobExternalId: string
  rootFolderId: number
  // The folder's name (or path), so it can be named on any page
  folderName: string | null
  folderPath?: string | null
  status: ScanTaskStatus
  startedAt: string
  // A start only this tab knows (on its way, or failed): the server's start time of the newest scan the tab
  // knew then, null when it knew none. Its own startedAt is the browser's clock, which can be minutes off
  // the server's, so it is ordered right after that scan instead (see scanOrderTime)
  startedAfter?: string | null
  finishedAt: string | null
  error: string | null
  // Why it failed (see utils/libraryImportScanFailure)
  errorReason?: string | null
  itemCount: number | null
  // The newer scan that replaced it, when the server said Replaced
  replacedBy?: string
  // Started by another browser: this page's start joined it. Canceling it stops it for that browser
  // too, so the page asks first
  joined?: boolean
  // The folder of the job this scan queued behind, kept once the wait is over so the Jobs page can
  // still say what it waited for
  waitedBehind?: string
  // A scan another browser started: it lives in the history, never as the page's current scan, and
  // canceling it stops it for that browser too (asked first, as for a joined one)
  startedElsewhere?: boolean
  // Set when the page first found the scan (at its open): whether it was active then. The scan is not
  // news for the cog while it is still in that state; once it ends, it is
  foundAtOpenActive?: boolean
  // Waits for another job; cleared when the user decides, or the other job ends
  waitingForUser?: ScanWaitingForUser
  waitingForStop?: ScanWaitingForStop
  // Settled by itself once the other job ended (not by the user)
  resolvedAutomatically?: ScanResolvedAutomatically
  // The folder could not be scanned at the start, and the server said why in its own words: kept
  // in error rather than described by the page
  startRefused?: boolean
}

// The statuses of a scan that is not over: this browser runs one scan at a time, Scan is blocked
// while it is
const ACTIVE_STATUSES: readonly ScanTaskStatus[] = ['starting', 'queued', 'running', 'canceling']

export function isActiveScanStatus(status: ScanTaskStatus | undefined): boolean {
  return !!status && ACTIVE_STATUSES.includes(status)
}

// The failure reason of a scan its root folder could not be opened for (UnmatchedScanFailureReason)
export const UNMATCHED_SCAN_FOLDER_INACCESSIBLE = 'folder-inaccessible'
// The failure reason the page gives a start the server never answered (and tells the server)
export const UNMATCHED_SCAN_START_UNANSWERED = 'start-unanswered'
// The stale scans the browser keeps, newest first (what the server says is gone: replaced, expired;
// and the failed or canceled scans a newer scan of their folder superseded): the Jobs page lists
// them, under Stale. Older stale scans are not listed
export const SCAN_JOB_STALE_HISTORY_KEPT = 50
// The scans the Library Import scan history shows
export const SCAN_HISTORY_SHOWN = 10
// Why a scan could not start, when the server's answer gave no message of its own
export const START_FAILED_MESSAGE =
  'The server could not start the scan. Try again, or check the server logs.'
// Why a scan failed when its results could not be read
export const SCAN_END_UNREADABLE_MESSAGE =
  'The server sent an answer about this scan the page could not read.'

// Where a scan stands among the others, on the server's clock only: scans are ordered by it, never by the
// time the page shows. On a tie with the scan it came after, a start of this tab is the newer one
export function scanOrderTime(
  scan: Pick<LibraryImportScanTask, 'startedAt' | 'startedAfter'>,
): number {
  return (
    Date.parse(scan.startedAfter === undefined ? scan.startedAt : (scan.startedAfter ?? '')) || 0
  )
}

// The scans of the session in one order, everywhere: newest started first, whichever browser ran
// them. The current scan is only this browser's own scan to follow, cancel and start one after, not
// the latest one; it comes first only when it started with another scan (the sort is stable).
export function sessionScansNewestFirst(
  currentScan: LibraryImportScanTask | null,
  scanHistory: readonly LibraryImportScanTask[],
): LibraryImportScanTask[] {
  return [...(currentScan ? [currentScan] : []), ...scanHistory].sort(
    (left, right) => scanOrderTime(right) - scanOrderTime(left),
  )
}
