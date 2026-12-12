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
  HTTP_BAD_GATEWAY,
  HTTP_GATEWAY_TIMEOUT,
  HTTP_REQUEST_TIMEOUT,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  NETWORK_ERROR_MESSAGE,
} from '@/services/httpStatus'

// What a scan is, from the page's point of view: the server's state for its job (queued, running,
// done, failed, canceled, replaced, expired), the page's own requests still waiting for an answer
// (starting, canceling), or the server not knowing the job any more (invalid).
export const SCAN_TASK_STATUSES = [
  // The page's start has not been answered yet (its tries counted in startTries)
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
  // The server's Replaced (replacedBy): a newer scan of the folder completed
  'replaced',
  // The server's Expired: the hour it keeps a finished job passed
  'expired',
  // A 404 to a job the page had as queued, running or done: the server has no trace of it
  'invalid',
] as const

export type ScanTaskStatus = (typeof SCAN_TASK_STATUSES)[number]

// Why a scan waits for another job: the scan of its folder it joined, or the job ahead of it in the
// queue (any folder). blockedBy is what the server said of that job
export interface ScanWaitingForUser {
  reason: 'joined' | 'queued'
  blockedBy: { rootFolderPath: string; startedAt: string }
}

// How a scan that waited for another job settled by itself, for the page to tell the user
export type ScanResolvedAutomatically =
  | 'joined'
  | 'started-after-wait'
  | 'started-after-joined-scan-ended'

export const SCAN_RESOLUTIONS: readonly ScanResolvedAutomatically[] = [
  'joined',
  'started-after-wait',
  'started-after-joined-scan-ended',
]

// A scan of one root folder, from its start to its end. Kept in this browser (every tab, across
// restarts), so the page shows it again after a reload, finished or not.
export interface LibraryImportScanTask {
  // The UUID the page makes for the job when the scan starts and knows it by for good (start,
  // status, results, cancel, its end event); the server's own id never leaves the server. Saved
  // before the start is sent, so a reload or a lost answer still finds the job. Also the scan's key
  // in the scan lists. While this page waits for a scan it joined, it is that scan's id.
  jobExternalId: string
  // The id made at the click, kept while the page waits after a join: its own start goes out under
  // it if the joined scan ends without results
  ownJobExternalId?: string
  rootFolderId: number
  // The folder's name (or path) when the scan started, so it can be named on any page
  folderName: string | null
  // The folder's path when the scan started
  folderPath?: string | null
  status: ScanTaskStatus
  // Consecutive tries of the start that got no answer at all, while starting
  startTries?: number
  // When a tab began asking about the current try (ms since the epoch): the other tabs, which wait
  // for the same slot, leave it to that tab
  startTryClaimedAt?: number
  startedAt: string
  finishedAt: string | null
  error: string | null
  // Why it failed (see utils/libraryImportScanFailure)
  errorReason?: string | null
  itemCount: number | null
  // When the server removes a done scan's job (the time it gave)
  expiresAt?: string | null
  // The newer scan that replaced it, when the server said Replaced
  replacedBy?: string
  // Started by another browser: this page's start joined it (the server answered with its id).
  // Canceling it stops it for that browser too, so the page asks first
  joined?: boolean
  // A job another browser started that this page only learnt of from the server's list: it lives in
  // the history, never as the page's current scan, and is followed like any scan while it is active.
  // Canceling it stops it for that browser too (asked first, as for a joined one)
  startedElsewhere?: boolean
  // Set when the page first found the job (at its open): whether the job was active then. The job
  // is not news for the cog while it is still in that state; once it ends, it is
  foundAtOpenActive?: boolean
  // Waits for another job; cleared when the user decides, or the other job ends
  waitingForUser?: ScanWaitingForUser
  // Settled by itself once the other job ended (not by the user)
  resolvedAutomatically?: ScanResolvedAutomatically
  // The folder could not be scanned at the start, and the server said why in its own words: kept
  // in error rather than described by the page
  startRefused?: boolean
}

// The statuses of a scan that is not over: this browser runs one scan at a time, Scan is blocked
// while it is
const ACTIVE_STATUSES: readonly ScanTaskStatus[] = ['starting', 'queued', 'running', 'canceling']
// The statuses followed on the server (polled for their state)
const FOLLOWED_STATUSES: readonly ScanTaskStatus[] = ['queued', 'running']

export function isActiveScanStatus(status: ScanTaskStatus | undefined): boolean {
  return !!status && ACTIVE_STATUSES.includes(status)
}

export function isFollowedScanStatus(status: ScanTaskStatus | undefined): boolean {
  return !!status && FOLLOWED_STATUSES.includes(status)
}

// The failure reason of a scan its root folder could not be opened for (UnmatchedScanFailureReason)
export const UNMATCHED_SCAN_FOLDER_INACCESSIBLE = 'folder-inaccessible'
// The failure reason the page gives a start the server never answered (and tells the server)
export const UNMATCHED_SCAN_START_UNANSWERED = 'start-unanswered'
// The server's refusal of a start whose job id it already has an end for (a cancel or a failure that
// came first, a purged job): its answer says how the job ended
export const UNMATCHED_SCAN_JOB_ENDED = 'unmatched_scan_job_ended'
// The scans the user erased that another browser's job list could bring back, kept so the list
// does not list them again; the oldest are forgotten first
export const ERASED_SCAN_IDS_KEPT = 200
// The stale scans the browser keeps, newest first (what the server says is gone: replaced, expired,
// unknown; and the failed or canceled scans a newer scan of their folder superseded): the Jobs page
// lists them, under Stale. Older stale scans are erased; the current scan is never erased.
export const SCAN_JOB_STALE_HISTORY_KEPT = 50
// The scans the Library Import scan history shows
export const SCAN_HISTORY_SHOWN = 10
// The longest delay a browser timer holds (a longer one fires at once)
export const MAX_TIMER_DELAY_MS = 2 ** 31 - 1
// A done scan the server still has past the time it gave is asked about again after this, not in a
// loop
export const EXPIRY_REASK_MS = 60_000
// A start gives up after this many consecutive tries that got no answer at all
export const START_MAX_TRIES = 5
// A start that got no answer is asked about after this
export const START_RETRY_MS = 5_000
// What a task keeps of its start's tries while starting, and drops once the start has an answer
export const START_TRIES_CLEARED = { startTries: undefined, startTryClaimedAt: undefined }
// A followed scan is asked about this often, whatever SignalR does
export const SCAN_POLL_INTERVAL_MS = 5_000
// How long a cancel that got no answer waits before it is sent again: longer each time, reset by any
// answer (a server that keeps failing is not asked every few seconds for good)
export const CANCEL_RETRY_DELAYS_MS = [5_000, 10_000, 30_000, 60_000]
// Why a scan could not start, when the server's answer gave no message of its own
export const START_FAILED_MESSAGE =
  'The server could not start the scan. Try again, or check the server logs.'
// Why a followed scan failed when how it ended could not be read
export const SCAN_END_UNREADABLE_MESSAGE =
  'The server sent an answer about this scan the page could not read.'

// No answer from the server itself: none at all (the network, an error of the page's own), or one
// lost on the way or not processed (a proxy's 502 or 504, a timeout, a 503 or 429): the start may
// or may not have reached it, so the page asks about it. Other statuses are the server's own
// refusal.
export function noAnswer(requestError: unknown): boolean {
  const httpStatus = (requestError as { status?: unknown })?.status
  return (
    typeof httpStatus !== 'number' ||
    [
      HTTP_BAD_GATEWAY,
      HTTP_GATEWAY_TIMEOUT,
      HTTP_REQUEST_TIMEOUT,
      HTTP_SERVICE_UNAVAILABLE,
      HTTP_TOO_MANY_REQUESTS,
    ].includes(httpStatus)
  )
}

// A cancel worth sending again soon: no answer (the network, a proxy's 502 or 504, a timeout), or
// the server busy (503, 429). A refusal (signed out, forbidden, a server error) would only be
// refused again: it waits for the next check. An error of the page's own is no reason at all
export function cancelNotAnswered(cancelError: unknown): boolean {
  const failure = cancelError as { status?: unknown; message?: unknown } | undefined
  if (typeof failure?.status !== 'number') return failure?.message === NETWORK_ERROR_MESSAGE
  return [
    HTTP_REQUEST_TIMEOUT,
    HTTP_TOO_MANY_REQUESTS,
    HTTP_BAD_GATEWAY,
    HTTP_SERVICE_UNAVAILABLE,
    HTTP_GATEWAY_TIMEOUT,
  ].includes(failure.status)
}

// Why the server would not start a scan: an unavailable root folder is one the page can explain;
// otherwise the server's own message, not the raw response
export function startRefusal(startError: unknown): { error: string; reason: string } {
  const failure = startError as { body?: string } | undefined
  let body: { message?: string; code?: string } = {}
  try {
    body = JSON.parse(failure?.body ?? '{}') ?? {}
  } catch {
    body = {}
  }
  const error = body.message || START_FAILED_MESSAGE
  if (body.code === 'root_folder_scan_unavailable')
    return { error, reason: UNMATCHED_SCAN_FOLDER_INACCESSIBLE }
  return { error, reason: 'start-failed' }
}

// The scans of the session in one order, everywhere: newest started first, whichever browser ran
// them. The current scan is only this browser's own scan to follow, cancel and start one after, not
// the latest one; it comes first only when it started with another scan (the sort is stable).
export function sessionScansNewestFirst(
  currentScan: LibraryImportScanTask | null,
  scanHistory: readonly LibraryImportScanTask[],
): LibraryImportScanTask[] {
  const startedAt = (scan: LibraryImportScanTask) => Date.parse(scan.startedAt) || 0
  return [...(currentScan ? [currentScan] : []), ...scanHistory].sort(
    (left, right) => startedAt(right) - startedAt(left),
  )
}
