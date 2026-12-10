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
import type { UnmatchedFilesResponse } from '@/types'

export type UnmatchedScanJobOutcome =
  | { kind: 'completed'; response: UnmatchedFilesResponse }
  | { kind: 'failed'; error: string; reason: string }
  | { kind: 'canceled' }

const POLL_INTERVAL_MS = 2500

// Follows one unmatched scan job until it ends: its SignalR event asks for its status at once. An
// event is only missed while SignalR is disconnected: polling runs then, and a reconnection asks at
// once (a server restart lost the job: 404). The outcome is reported once. Returns a function that stops
// following the job (the job itself goes on: canceling it is a separate call).
export function followUnmatchedScanJob(
  jobExternalId: string,
  onEnd: (scanOutcome: UnmatchedScanJobOutcome) => void,
): () => void {
  let stopped = false
  let checking = false
  let checkAgain = false

  const offSignalR = signalRService.onUnmatchedScanComplete((scanCompletionPayload) => {
    if (scanCompletionPayload.jobExternalId === jobExternalId) void check()
  })
  let pollTimer: ReturnType<typeof setInterval> | null = null
  function startPolling() {
    if (!pollTimer && !stopped)
      pollTimer = setInterval(() => void check({ pollTick: true }), POLL_INTERVAL_MS)
  }
  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }
  const offConnected = signalRService.onConnected(() => {
    stopPolling()
    void check()
  })
  const offDisconnected = signalRService.onDisconnected(startPolling)
  if (!signalRService.isConnected) startPolling()

  function stop() {
    stopped = true
    offSignalR()
    offConnected()
    offDisconnected()
    stopPolling()
  }

  function end(scanOutcome: UnmatchedScanJobOutcome) {
    stop()
    onEnd(scanOutcome)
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
      const unmatchedResults = await apiService.getUnmatchedResults(jobExternalId)
      if (stopped) return
      if (unmatchedResults.status === 'Completed')
        end({ kind: 'completed', response: unmatchedResults })
      else if (unmatchedResults.status === 'Failed')
        end({
          kind: 'failed',
          error: unmatchedResults.error ?? 'Scan failed',
          reason: unmatchedResults.errorReason ?? 'scan-failed',
        })
      else if (unmatchedResults.status === 'Canceled') end({ kind: 'canceled' })
      // Still running, and SignalR is there: its end event will tell
      else if (signalRService.isConnected) stopPolling()
    } catch (statusError) {
      if (stopped) return
      if ((statusError as { status?: number })?.status === HTTP_NOT_FOUND) {
        end({
          kind: 'failed',
          error:
            'The server no longer has this scan: it restarted, or the results expired or were replaced. Scan again.',
          reason: 'scan-lost',
        })
      }
      // Anything else is transient, but no event may come again for it (the one that asked was
      // this job's end): polling asks until the server answers
      else startPolling()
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
