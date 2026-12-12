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
import type { ScanTaskCore } from '@/stores/libraryImportScanTasks'
import { onScopeDispose } from 'vue'
import { apiService } from '@/services/api'
import { resultsState, scanFailedState } from '@/services/unmatchedScanJob'
import { SCAN_CANCELED_HERE } from '@/utils/libraryImportScanFailure'
import {
  endedScanPatch,
  type ScanServerState,
  serverStatusKind,
} from '@/utils/libraryImportScanServerState'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  CANCEL_RETRY_DELAYS_MS,
  cancelNotAnswered,
  isFollowedScanStatus,
  SCAN_END_UNREADABLE_MESSAGE,
  START_TRIES_CLEARED,
} from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'

// Canceling a scan: the page says it is canceling at once, the server's answer says how it ended
export function installScanCancels(core: ScanTaskCore) {
  const { scanTask, scanTaskActive, scanHistory } = core

  // Stops the running scan on the server: the scan is canceling until the server answers, then it is
  // what the server says (canceled, or ended just before: with its results or its failure). Given a
  // scan (a question asked about it, a Jobs row), only that scan: another one current by then is
  // left running.
  async function cancelScan(jobExternalId?: string) {
    const canceledScan = await withScanStateLock(() => {
      core.syncSharedState()
      if (jobExternalId !== undefined && scanTask.value?.jobExternalId !== jobExternalId)
        return _cancelElsewhereScan(jobExternalId)
      return _cancelHere()
    })
    if (canceledScan) await _sendCancel(canceledScan)
  }

  // The user decided about a scan that waits for another job (Follow it, or Wait): the page settles
  // nothing for them from now on, and the other job's end is this scan's end
  function stopWaitingForUser(jobExternalId: string) {
    return withScanStateLock(() => {
      core.syncSharedState()
      const waitingScanTask = scanTask.value
      if (waitingScanTask?.jobExternalId !== jobExternalId || !waitingScanTask.waitingForUser)
        return
      // The page's own start will not go out any more: the id made at the click is not kept
      core.setTask({ ...waitingScanTask, waitingForUser: undefined, ownJobExternalId: undefined })
    })
  }

  // The page's part of canceling a scan another browser started (it lives in the history, the
  // page's current scan stays as it is): canceling until the server answers, as for the current one
  function _cancelElsewhereScan(jobExternalId: string): string | null {
    const elsewhereScan = scanHistory.value.find((scan) => scan.jobExternalId === jobExternalId)
    if (!elsewhereScan?.startedElsewhere || !isFollowedScanStatus(elsewhereScan.status)) return null
    core.patchScan(jobExternalId, { status: 'canceling', ...START_TRIES_CLEARED })
    // Not followed any more: the server's answer to the cancel says how it ended
    core.followElsewhereScans()
    return jobExternalId
  }

  // The page's part of a cancel, under the lock. Gives the job external id to send the cancel for
  function _cancelHere(): string | null {
    const canceledScanTask = scanTask.value
    if (!canceledScanTask || !scanTaskActive.value || canceledScanTask.status === 'canceling')
      return null
    // What this tab still has on its way for it (its start, a check) is ignored from now on
    ++core.scanSequence
    core.stopFollowingScan?.()
    core.stopFollowingScan = null
    // The scan it joined is another browser's job: this page's own start never made one, so there
    // is nothing to cancel on the server, and the scan ends here
    if (canceledScanTask.waitingForUser?.reason === 'joined') {
      core.setTask({
        ...canceledScanTask,
        status: 'canceled',
        error: null,
        errorReason: SCAN_CANCELED_HERE,
        finishedAt: new Date().toISOString(),
        waitingForUser: undefined,
        // Its own start will not go out any more
        ownJobExternalId: undefined,
      })
      return null
    }
    // Saved canceling before the request goes out: a tab closed while it is on its way leaves it to
    // be sent again by the next page. Scan stays blocked until the server answers
    core.setTask({
      ...canceledScanTask,
      status: 'canceling',
      ...START_TRIES_CLEARED,
      waitingForUser: undefined,
    })
    return canceledScanTask.jobExternalId
  }

  // The cancels this tab has on their way: not sent again meanwhile
  const cancelsInFlight = new Set<string>()

  // Asks the server to cancel the job, until it answers: its answer says how the job ended. It may
  // have ended just before: the scan then ends as the server says, with its results or its failure.
  // No answer, or the server busy: sent again, less and less often; refused (signed out, forbidden,
  // a server error): kept canceling and sent at the next check (a page opened, a reconnection, the
  // tab shown again, the sign-in)
  async function _sendCancel(jobExternalId: string) {
    if (cancelsInFlight.has(jobExternalId)) return
    cancelsInFlight.add(jobExternalId)
    let serverStatus: string
    try {
      ;({ status: serverStatus } = await apiService.cancelUnmatchedScan(jobExternalId))
    } catch (cancelError) {
      logger.debug('[libraryImport] Failed to cancel the scan:', cancelError)
      if (cancelNotAnswered(cancelError)) _retryCancelsLater()
      else cancelRetryCount = 0
      return
    } finally {
      cancelsInFlight.delete(jobExternalId)
    }
    cancelRetryCount = 0
    await _answered(jobExternalId, serverStatus)
  }

  // The scan is what the server's answer to its cancel says. A state the page can't read yet (the
  // results of a scan that completed) leaves it canceling: the cancel is sent again at the next check
  async function _answered(jobExternalId: string, serverStatus: string) {
    const kind = serverStatusKind(serverStatus)
    let scanState: ScanServerState | null = null
    try {
      if (kind === 'completed')
        scanState = resultsState(await apiService.getUnmatchedResults(jobExternalId))
      else if (kind === 'failed') scanState = await scanFailedState(jobExternalId)
      else if (kind === 'canceled' || kind === 'replaced' || kind === 'expired')
        scanState = { kind }
    } catch (resultsError) {
      logger.debug('[libraryImport] Failed to read how the canceled scan ended:', resultsError)
      return
    }
    if (!scanState) return
    const answeredState = scanState
    await withScanStateLock(() => {
      if (core.disposed) return
      core.syncSharedState()
      // Another scan started meanwhile, or this one was erased: it stays as the page left it
      if (core.scanOf(jobExternalId)?.status !== 'canceling') return
      if (answeredState.kind !== 'completed') {
        const endedPatch = endedScanPatch(answeredState, true, new Date().toISOString())
        if (endedPatch) core.patchScan(jobExternalId, endedPatch)
        return
      }
      // A scan of another browser is in the history: its results go to the rows when its folder is
      // shown
      if (scanTask.value?.jobExternalId !== jobExternalId) {
        core.finishElsewhereScan(jobExternalId, answeredState.response)
        return
      }
      try {
        core.applyScanResults(answeredState.response)
      } catch (applyError) {
        // As for a followed scan: it ends failed, rather than canceled with results it has
        logger.debug('[libraryImport] Failed to apply the canceled scan results:', applyError)
        core.endTask('failed', SCAN_END_UNREADABLE_MESSAGE, 'scan-failed')
      }
    })
  }

  // The cancels the server has not answered yet are sent now (another tab's included: it may have
  // closed meanwhile)
  function _sendPendingCancels() {
    for (const keptScanTask of [scanTask.value, ...scanHistory.value])
      if (keptScanTask?.status === 'canceling') void _sendCancel(keptScanTask.jobExternalId)
  }

  // The cancels without an answer are sent again later (one timer for them all), waiting longer
  // after each failure. A hidden tab sends nothing: shown again, it sends what is left
  let cancelRetryTimer: ReturnType<typeof setTimeout> | null = null

  let cancelRetryCount = 0

  function _retryCancelsLater() {
    if (cancelRetryTimer || core.disposed) return
    const retryDelay =
      CANCEL_RETRY_DELAYS_MS[Math.min(cancelRetryCount, CANCEL_RETRY_DELAYS_MS.length - 1)]
    cancelRetryCount += 1
    cancelRetryTimer = setTimeout(() => {
      cancelRetryTimer = null
      if (typeof document !== 'undefined' && document.hidden) return
      void withScanStateLock(() => {
        core.syncSharedState()
        _sendPendingCancels()
      })
    }, retryDelay)
  }

  core.sendPendingCancels = _sendPendingCancels
  onScopeDispose(() => {
    if (cancelRetryTimer) clearTimeout(cancelRetryTimer)
    cancelRetryTimer = null
  })
  return { cancelScan, stopWaitingForUser }
}
