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

// A scan of one root folder, from its start to its end. Kept in this browser (every tab, across
// restarts), so the page shows it again after a reload, finished or not.
export interface LibraryImportScanTask {
  // The UUID the page makes for the job when the scan starts and knows it by for good (start,
  // status, results, cancel, its end event); the server's own id never leaves the server. Saved
  // before the start is sent, so a reload or a lost answer still finds the job. Also the scan's key
  // in the scan lists. A start that joined another browser's scan takes that scan's id.
  jobExternalId: string
  rootFolderId: number
  // The folder's name (or path) when the scan started, so it can be named on any page
  folderName: string | null
  // The folder's path when the scan started (a scan saved before paths were kept has none)
  folderPath?: string | null
  status: 'starting' | 'running' | 'done' | 'failed' | 'canceled'
  startedAt: string
  finishedAt: string | null
  error: string | null
  // Why it failed (see utils/libraryImportScanFailure); a scan saved before reasons were kept has none
  errorReason?: string | null
  itemCount: number | null
  // The server no longer has this scan's results (it restarted, the job expired, or a newer scan
  // completed on the folder): stale, never asked about again (a scan only replaced is marked stale)
  resultsGone?: boolean
  // When the server removes a finished scan's job (the time it gave)
  resultsExpireAt?: string | null
  // Canceled by this browser, the server not having confirmed the cancel yet: saved with the cancel
  // before its request goes out, and sent again until the server answers it (a closed tab leaves it
  // to the next page). The server keeps a cancel that arrives before its start and refuses that
  // start, so a confirmed cancel is final, whatever the order the two requests arrived in
  cancelUnconfirmed?: boolean
  // Stale for good: once replaced by a newer scan of its folder, it stays stale even when that scan
  // is erased (utils/libraryImportScanStaleness)
  stale?: boolean
  // Started by another browser: this page's start joined it (the server answered with its id).
  // Canceling it stops it for that browser too, so the page asks first
  joined?: boolean
  // Its start never reached the server (refused, or interrupted): the server never had it, so it
  // replaces nothing (utils/libraryImportScanStaleness)
  neverReachedServer?: boolean
}

// The failure reason of a scan its root folder could not be opened for (UnmatchedScanFailureReason)
export const UNMATCHED_SCAN_FOLDER_INACCESSIBLE = 'folder-inaccessible'
// The server's refusal of a start whose scan was canceled before the start reached it
export const UNMATCHED_SCAN_JOB_CANCELED = 'unmatched_scan_job_canceled'
// The stale scans the browser keeps, newest first (a scan replaced by a newer one of its folder, or
// whose results the server no longer has): the Jobs page lists them, under Stale. Older stale scans
// are erased. The latest scan of a folder counts only once stale itself (its results gone); the
// current scan, stale or not, is never erased.
export const SCAN_JOB_STALE_HISTORY_KEPT = 50
// The scans the Library Import scan history shows
export const SCAN_HISTORY_SHOWN = 10
// A scan reloaded while starting, that the server never received, is sent again within this time
export const START_RESEND_WINDOW_MS = 10 * 60_000
// The longest delay a browser timer holds (a longer one fires at once)
export const MAX_TIMER_DELAY_MS = 2 ** 31 - 1
// A starting scan the server could not be asked about (the network) is asked about again after this
export const START_RETRY_MS = 5_000
// How long a cancel that got no answer waits before it is sent again: longer each time, reset by any
// answer (a server that keeps failing is not asked every few seconds for good)
export const CANCEL_RETRY_DELAYS_MS = [5_000, 10_000, 30_000, 60_000]
// Why a scan could not start, when the server's answer gave no message of its own
export const START_FAILED_MESSAGE =
  'The server could not start the scan. Try again, or check the server logs.'
// Why a followed scan failed when how it ended could not be read
export const SCAN_END_UNREADABLE_MESSAGE =
  'The server sent an answer about this scan the page could not read.'

// No answer from the server itself: none at all (the network), or one lost on the way (a proxy's
// 502 or 504, a timeout): the start may have reached it. A 503 or 429 says it was not processed,
// and other statuses are the server's own refusal.
export function noAnswer(requestError: unknown): boolean {
  const httpStatus = (requestError as { status?: unknown })?.status
  return (
    typeof httpStatus !== 'number' ||
    httpStatus === HTTP_BAD_GATEWAY ||
    httpStatus === HTTP_GATEWAY_TIMEOUT ||
    httpStatus === HTTP_REQUEST_TIMEOUT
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
export function startRefusal(startError: unknown): {
  error: string
  reason: string
  code?: string
} {
  const failure = startError as { body?: string } | undefined
  let body: { message?: string; code?: string } = {}
  try {
    body = JSON.parse(failure?.body ?? '{}') ?? {}
  } catch {
    body = {}
  }
  const error = body.message || START_FAILED_MESSAGE
  if (body.code === 'root_folder_scan_unavailable')
    return { error, reason: UNMATCHED_SCAN_FOLDER_INACCESSIBLE, code: body.code }
  return { error, reason: 'start-failed', code: body.code }
}
