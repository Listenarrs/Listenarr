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
import { HTTP_NOT_FOUND } from '@/services/httpStatus'
import { SCAN_CANCELED_HERE } from '@/utils/libraryImportScanFailure'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  type LibraryImportScanTask,
  noAnswer,
  START_RESEND_WINDOW_MS,
  START_RETRY_MS,
  startRefusal,
  UNMATCHED_SCAN_JOB_CANCELED,
} from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'
import { randomUuid } from '@/utils/uuid'

// Starting a scan: the start sent under the job external id the page made, a start that got no
// answer asked about and sent again, a start another tab left picked up
export function installScanStarts(core: ScanTaskCore) {
  const { scanTask, scanHistory, scanTaskActive } = core
  const { showFolder } = core.context

  // Scans a folder and shows it. One scan at a time: while a scan runs, of this folder or another,
  // whichever tab or browser started it, nothing starts (the page says a scan is already running).
  // Decided under the browser-wide lock, from the scans read fresh: two tabs clicking Scan at once
  // give one start
  async function triggerScan(id: number): Promise<boolean> {
    core.listenToServer()
    const startingScan = await withScanStateLock(() => {
      core.syncSharedState()
      if (scanTaskActive.value) {
        if (scanTask.value?.rootFolderId === id) showFolder(id)
        return null
      }
      const scanSequence = ++core.scanSequence
      showFolder(id)
      // The previous scan joins the history; saved with the new one current, below
      if (scanTask.value) scanHistory.value = [scanTask.value, ...scanHistory.value]
      // The job external id is made here and saved before the request: a reload while it is on its
      // way still finds the scan (the server never runs the same start twice)
      core.setTask({
        jobExternalId: randomUuid(),
        rootFolderId: id,
        ...core.folderLabels(id),
        status: 'starting',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        errorReason: null,
        itemCount: null,
      })
      // Saved with it current. The previous scans of this folder go stale only once the server has
      // it (replacesEarlierScans)
      core.saveHistory(scanHistory.value)
      return { scanSequence, startingScanTask: scanTask.value! }
    })
    // The request goes once the lock is released: another tab waits for the decision, not the server
    if (!startingScan) return false
    await _sendStart(startingScan.scanSequence, startingScan.startingScanTask)
    return true
  }

  // Asks the server to start the task's scan under its job external id, then follows it. A folder
  // already scanned (another tab or browser started it): the start joins that scan, which the
  // answer names, and the page follows it instead.
  async function _sendStart(scanSequence: number, startingScanTask: LibraryImportScanTask) {
    startsInFlight.add(startingScanTask.jobExternalId)
    let runsAs: string
    try {
      ;({ jobExternalId: runsAs } = await apiService.scanUnmatchedFiles(
        startingScanTask.rootFolderId,
        startingScanTask.jobExternalId,
      ))
    } catch (startError) {
      // Applied under the lock, on the scans read fresh: another tab may have canceled or replaced
      // the scan meanwhile
      await withScanStateLock(() => {
        core.syncSharedState()
        // No HTTP status counts as no answer here, a page-side error too: a start whose 200 the
        // page could not read did reach the server, so it is asked about rather than ended
        const refusal = noAnswer(startError) ? null : startRefusal(startError)
        // Refused because its scan was canceled first: the server has that cancel, it is final
        if (refusal?.code === UNMATCHED_SCAN_JOB_CANCELED) {
          core.patchScan(startingScanTask.jobExternalId, { cancelUnconfirmed: false })
          if (scanSequence === core.scanSequence)
            core.endTask('canceled', null, SCAN_CANCELED_HERE, { cancelUnconfirmed: false })
          return
        }
        // Canceled meanwhile: its cancel says how it ends, whatever this answer
        if (scanSequence !== core.scanSequence) return
        if (!refusal) {
          // The request may still have reached the server: it stays starting, asked about soon
          _retryStartLater(startingScanTask)
        } else {
          core.endTask('failed', refusal.error, refusal.reason, { neverReachedServer: true })
        }
      })
      return
    } finally {
      startsInFlight.delete(startingScanTask.jobExternalId)
    }
    if (core.disposed) return
    const joined = runsAs !== startingScanTask.jobExternalId
    await withScanStateLock(() => {
      core.syncSharedState()
      if (core.disposed) return
      // Canceled while the start was on its way: its cancel, confirmed or still sent until it is,
      // stops the job this start made (a start that joined another browser's scan made none, and
      // that scan runs on)
      if (scanSequence !== core.scanSequence) return
      const startedScanTask = scanTask.value
      // Another tab got there first (it followed the scan already)
      if (
        startedScanTask?.jobExternalId !== startingScanTask.jobExternalId ||
        startedScanTask.status !== 'starting'
      )
        return
      if (joined) {
        // That scan is the page's from now on, under its id; listed once, even if this browser held
        // it
        scanHistory.value = scanHistory.value.filter(
          (historyScanTask) => historyScanTask.jobExternalId !== runsAs,
        )
        core.setTask({ ...startedScanTask, jobExternalId: runsAs, status: 'running', joined: true })
      } else {
        core.setTask({ ...startedScanTask, status: 'running' })
      }
      core.followScan(scanSequence, runsAs)
    })
  }

  // The scans whose start (or the question about it) is on its way from this tab: not asked about
  // nor sent again meanwhile. Several at once: a canceled start may still be on its way when the
  // next one is sent
  const startsInFlight = new Set<string>()

  // A starting scan the server may or may not have received (a reload, or a start that got no
  // answer). Known: follow it. Unknown: send it again under the same UUID, unless it started too long
  // ago to still mean it. The server unreachable: it stays starting, asked again in a few seconds.
  async function _resumeStart(startingScanTask: LibraryImportScanTask) {
    const scanSequence = core.scanSequence
    startsInFlight.add(startingScanTask.jobExternalId)
    let received = false
    try {
      await apiService.getUnmatchedScanStatus(startingScanTask.jobExternalId)
      received = true
    } catch (statusError) {
      if ((statusError as { status?: number })?.status !== HTTP_NOT_FOUND) {
        logger.debug('[libraryImport] Failed to check a starting scan:', statusError)
        startsInFlight.delete(startingScanTask.jobExternalId)
        // Only a question: asked again whatever the error
        _retryStartLater(startingScanTask)
        return
      }
    }
    // Decided under the lock, on the scans read fresh: another tab may have followed, canceled or
    // replaced it meanwhile
    let sendAgain = false
    try {
      sendAgain = await withScanStateLock(() => {
        core.syncSharedState()
        const resumedScanTask = scanTask.value
        if (
          core.disposed ||
          scanSequence !== core.scanSequence ||
          resumedScanTask?.jobExternalId !== startingScanTask.jobExternalId ||
          resumedScanTask.status !== 'starting'
        )
          return false
        if (received) {
          core.setTask({ ...resumedScanTask, status: 'running' })
          core.followScan(scanSequence, startingScanTask.jobExternalId)
          return false
        }
        if (Date.now() - Date.parse(startingScanTask.startedAt) > START_RESEND_WINDOW_MS) {
          core.endTask('failed', null, 'start-interrupted', { neverReachedServer: true })
          return false
        }
        return true
      })
    } catch (lockError) {
      // Nothing decided: it stays starting, asked about again at the next check
      logger.debug('[libraryImport] Failed to decide about a starting scan:', lockError)
    } finally {
      // Not on its way any more, unless sent again just below
      if (!sendAgain) startsInFlight.delete(startingScanTask.jobExternalId)
    }
    if (sendAgain) await _sendStart(scanSequence, startingScanTask)
  }

  // A starting scan the server could not be asked about: asked again in a few seconds, until the
  // server answers (followed, sent again within the window, or interrupted after it)
  let startRetryTimer: ReturnType<typeof setTimeout> | null = null

  function _retryStartLater(startingScanTask: LibraryImportScanTask) {
    if (startRetryTimer) clearTimeout(startRetryTimer)
    startRetryTimer = null
    if (core.disposed) return
    startRetryTimer = setTimeout(() => {
      startRetryTimer = null
      const currentScanTask = scanTask.value
      if (
        currentScanTask?.jobExternalId === startingScanTask.jobExternalId &&
        currentScanTask.status === 'starting' &&
        !startsInFlight.has(startingScanTask.jobExternalId)
      )
        void _resumeStart(currentScanTask)
    }, START_RETRY_MS)
  }

  function _resumeStartingScan() {
    const currentScanTask = scanTask.value
    if (
      currentScanTask?.status === 'starting' &&
      !startsInFlight.has(currentScanTask.jobExternalId)
    )
      void _resumeStart(currentScanTask)
  }

  core.resumeStartingScan = _resumeStartingScan
  core.retryStartLater = _retryStartLater
  onScopeDispose(() => {
    if (startRetryTimer) clearTimeout(startRetryTimer)
    startRetryTimer = null
  })
  return { triggerScan }
}
