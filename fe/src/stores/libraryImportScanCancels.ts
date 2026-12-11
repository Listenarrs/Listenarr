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
import { SCAN_CANCELED_HERE } from '@/utils/libraryImportScanFailure'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  CANCEL_RETRY_DELAYS_MS,
  cancelNotAnswered,
  SCAN_END_UNREADABLE_MESSAGE,
} from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'

// Canceling a scan: the page's part at once, the server's sent until it confirms it
export function installScanCancels(core: ScanTaskCore) {
  const { scanTask, scanTaskActive, scanHistory } = core

  // Stops the running scan on the server and on the page (every tab: it is theirs too). The server
  // may have ended it a moment before: then the scan ends as the server says, with its results or
  // its failure. Given a scan (a question asked about it, a Jobs row), only that scan: another one
  // current by then is left running.
  async function cancelScan(jobExternalId?: string) {
    const canceledScan = await withScanStateLock(() => {
      core.syncSharedState()
      if (jobExternalId !== undefined && scanTask.value?.jobExternalId !== jobExternalId)
        return null
      return _cancelHere()
    })
    if (canceledScan) await _sendCancel(canceledScan)
  }

  // The page's part of a cancel, under the lock: the scan ends canceled at once, by this browser.
  // The folder then says so, like a failure, rather than showing its previous results. Gives the
  // job external id to send the cancel for
  function _cancelHere(): string | null {
    const canceledScanTask = scanTask.value
    if (!canceledScanTask || !scanTaskActive.value) return null
    // What this tab still has on its way for it (its start, a check) is ignored from now on
    ++core.scanSequence
    core.stopFollowingScan?.()
    core.stopFollowingScan = null
    // Saved unconfirmed before the request goes out. Until the server confirms it, it replaces
    // nothing (its start may never have reached the server)
    core.setTask({
      ...canceledScanTask,
      status: 'canceled',
      error: null,
      errorReason: SCAN_CANCELED_HERE,
      finishedAt: new Date().toISOString(),
      cancelUnconfirmed: true,
    })
    return canceledScanTask.jobExternalId
  }

  // The cancels this tab has on their way: not sent again meanwhile
  const cancelsInFlight = new Set<string>()

  // Asks the server to cancel the job, until it accepts: its answer confirms the cancel (the server
  // canceled the job, or keeps the cancel and will refuse its start). It may have ended just before:
  // the scan then ends as the server says, with its results or its failure. No answer, or the server
  // busy: sent again, less and less often; refused (signed out, forbidden, a server error): kept
  // unconfirmed and sent at the next check (a page opened, a reconnection, the sign-in)
  async function _sendCancel(jobExternalId: string) {
    if (cancelsInFlight.has(jobExternalId)) return
    cancelsInFlight.add(jobExternalId)
    let status: string
    try {
      ;({ status } = await apiService.cancelUnmatchedScan(jobExternalId))
    } catch (cancelError) {
      logger.debug('[libraryImport] Failed to cancel the scan:', cancelError)
      if (cancelNotAnswered(cancelError)) _retryCancelsLater()
      else cancelRetryCount = 0
      return
    } finally {
      cancelsInFlight.delete(jobExternalId)
    }
    cancelRetryCount = 0
    await core.updateScan(jobExternalId, { cancelUnconfirmed: false })
    if (status !== 'Completed' && status !== 'Failed') return
    try {
      const unmatchedResults = await apiService.getUnmatchedResults(jobExternalId)
      await withScanStateLock(() => {
        core.syncSharedState()
        // Another scan started meanwhile, or this one was erased: it stays as the page left it
        const canceledScanTask = scanTask.value
        if (canceledScanTask?.jobExternalId !== jobExternalId) return
        if (canceledScanTask.status !== 'canceled') return
        if (unmatchedResults.status !== 'Completed')
          core.endTask(
            'failed',
            unmatchedResults.error ?? 'Scan failed',
            unmatchedResults.errorReason ?? 'scan-failed',
          )
        else {
          try {
            core.applyScanResults(unmatchedResults)
          } catch (applyError) {
            // As for a followed scan: it ends failed, rather than canceled with results it has
            logger.debug('[libraryImport] Failed to apply the canceled scan results:', applyError)
            core.endTask('failed', SCAN_END_UNREADABLE_MESSAGE, 'scan-failed')
          }
        }
      })
    } catch (resultsError) {
      logger.debug('[libraryImport] Failed to read how the canceled scan ended:', resultsError)
    }
  }

  // The cancels the server has not confirmed yet are sent now (another tab's included: it may have
  // closed meanwhile)
  function _sendUnconfirmedCancels() {
    for (const keptScanTask of [scanTask.value, ...scanHistory.value])
      if (keptScanTask?.cancelUnconfirmed) void _sendCancel(keptScanTask.jobExternalId)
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
        _sendUnconfirmedCancels()
      })
    }, retryDelay)
  }

  core.sendCancel = _sendCancel
  core.sendUnconfirmedCancels = _sendUnconfirmedCancels
  onScopeDispose(() => {
    if (cancelRetryTimer) clearTimeout(cancelRetryTimer)
    cancelRetryTimer = null
  })
  return { cancelScan }
}
