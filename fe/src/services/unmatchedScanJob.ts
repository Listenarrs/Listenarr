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
import { apiService } from '@/services/api'
import { signalRService } from '@/services/signalr'
import { HTTP_NOT_FOUND } from '@/services/httpStatus'
import type { UnmatchedFilesResponse, UnmatchedScanStatusAnswer } from '@/types'
import { type ScanServerState, serverStatusKind } from '@/utils/libraryImportScanServerState'
import { SCAN_POLL_INTERVAL_MS } from '@/utils/libraryImportScanTask'

// Why a scan failed when the server did not say
const UNKNOWN_FAILURE_REASON = 'scan-failed'

// How a failed job failed: its status says it for a job the server no longer holds, the results of
// a held one do. Unreadable, it still failed
export async function scanFailedState(
  jobExternalId: string,
  statusErrorReason?: string | null,
): Promise<Extract<ScanServerState, { kind: 'failed' }>> {
  if (statusErrorReason) return { kind: 'failed', error: null, reason: statusErrorReason }
  try {
    const unmatchedResults = await apiService.getUnmatchedResults(jobExternalId)
    return {
      kind: 'failed',
      error: unmatchedResults.error ?? null,
      reason: unmatchedResults.errorReason ?? UNKNOWN_FAILURE_REASON,
    }
  } catch {
    return { kind: 'failed', error: null, reason: UNKNOWN_FAILURE_REASON }
  }
}

// What the results answer says the job is. The status and the results are two requests, and the
// server can drop or end the job between them: the results then say so (a replaced, expired, failed
// or canceled record with no rows) instead of answering 404, and they are not rows to show. Null for
// a job that still runs: asked again
export function resultsState(unmatchedResults: UnmatchedFilesResponse): ScanServerState | null {
  switch (serverStatusKind(unmatchedResults.status)) {
    case 'queued':
    case 'running':
      return null
    case 'failed':
      return {
        kind: 'failed',
        error: unmatchedResults.error ?? null,
        reason: unmatchedResults.errorReason ?? UNKNOWN_FAILURE_REASON,
      }
    case 'canceled':
      return { kind: 'canceled' }
    case 'replaced':
      return { kind: 'replaced', replacedBy: unmatchedResults.replacedBy }
    case 'expired':
      return { kind: 'expired' }
    default:
      return { kind: 'completed', response: unmatchedResults }
  }
}

// Follows one unmatched scan job until it ends. The page asks the server for its status every few
// seconds whatever SignalR does (an event can be missed while the connection looks fine), and at
// once on the job's own end event and on a reconnection. It reports what the server says each time
// it changes: queued, running, and then how the job ended (its results when it completed). Returns a
// function that stops following the job (the job itself goes on: canceling it is a separate call).
export function followUnmatchedScanJob(
  jobExternalId: string,
  onState: (scanState: ScanServerState) => void,
): () => void {
  let stopped = false
  let checking = false
  let checkAgain = false
  let lastReported: string | null = null

  const offSignalR = signalRService.onUnmatchedScanComplete((scanCompletionPayload) => {
    if (scanCompletionPayload.jobExternalId === jobExternalId) void check()
  })
  const offConnected = signalRService.onConnected(() => void check())
  const pollTimer = setInterval(() => void check({ pollTick: true }), SCAN_POLL_INTERVAL_MS)

  function stop() {
    stopped = true
    offSignalR()
    offConnected()
    clearInterval(pollTimer)
  }

  // A job still on the server is reported when its state changes, not at every poll
  function report(scanState: ScanServerState) {
    const ended = scanState.kind !== 'queued' && scanState.kind !== 'running'
    if (ended) stop()
    // A queued job's blocker is part of what it says: another job may take its place
    const reported = JSON.stringify(scanState)
    if (!ended && lastReported === reported) return
    lastReported = reported
    onState(scanState)
  }

  async function stateOf(statusAnswer: UnmatchedScanStatusAnswer): Promise<ScanServerState | null> {
    switch (serverStatusKind(statusAnswer.status)) {
      case 'queued':
        return statusAnswer.blockedBy
          ? { kind: 'queued', blockedBy: statusAnswer.blockedBy }
          : { kind: 'queued' }
      case 'running':
        return { kind: 'running' }
      case 'completed':
        // Fetched once, when the server says it completed; a failed fetch is asked again at the
        // next poll
        return resultsState(await apiService.getUnmatchedResults(jobExternalId))
      case 'failed':
        return scanFailedState(jobExternalId, statusAnswer.errorReason)
      case 'canceled':
        return { kind: 'canceled' }
      case 'replaced':
        return { kind: 'replaced', replacedBy: statusAnswer.replacedBy }
      case 'expired':
        return { kind: 'expired' }
      default:
        return null
    }
  }

  // pollTick: asked by the poll interval, which a check in flight already answers; an event or a
  // reconnection arriving meanwhile asks again, as that check may predate the end
  async function check({ pollTick = false } = {}): Promise<void> {
    if (stopped) return
    if (checking) {
      if (!pollTick) checkAgain = true
      return
    }
    checking = true
    try {
      const scanState = await stateOf(await apiService.getUnmatchedScanStatus(jobExternalId))
      if (stopped) return
      if (scanState) report(scanState)
    } catch (statusError) {
      if (stopped) return
      // The server has no trace of it. Anything else is transient: the next poll asks again
      if ((statusError as { status?: number })?.status === HTTP_NOT_FOUND)
        report({ kind: 'invalid' })
    } finally {
      checking = false
    }
    if (checkAgain && !stopped) {
      checkAgain = false
      await check()
    }
  }

  void check()
  return stop
}
