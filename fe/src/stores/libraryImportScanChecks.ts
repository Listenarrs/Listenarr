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
import { signalRService } from '@/services/signalr'
import { endedScanPatch, serverStatusKind } from '@/utils/libraryImportScanServerState'
import { onScanStateChanged, withScanStateLock } from '@/utils/libraryImportScanStorage'
import { type LibraryImportScanTask, SCAN_ROUND_INTERVAL_MS } from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'

// Keeping the done scans in step with the server: it may have replaced or expired their results, or
// forgotten them. The server says so when it can (UnmatchedScanJobChanged); the page asks (it never
// concludes) at the page load, on a reconnection (a restart tells nothing), when a scan ends, and in
// a round every SCAN_ROUND_INTERVAL_MS while the tab is visible and when it is shown again. The
// round and the same moments list the jobs the server holds for other browsers (modules/elsewhere)
export function installScanChecks(core: ScanTaskCore) {
  const { scanTask, scanHistory } = core

  // The scans whose results the page offers, and so follows until the server drops them: every done
  // scan (done is not final: the server replaces it at a newer scan of its folder, or expires it).
  // Any other state is over for good, or still being followed
  function _doneScans(): LibraryImportScanTask[] {
    return [...(scanTask.value ? [scanTask.value] : []), ...scanHistory.value].filter(
      (keptScanTask) => keptScanTask.status === 'done',
    )
  }

  let checkedSinceLoad = false

  // The first check of a page load asks about every done scan: the server may have restarted, or
  // another browser replaced the results, while the page was closed or reloading, which no
  // reconnection tells. Later checks ask only about a scan whose expiry is unknown. Called when the
  // scans are restored: app start, Library Import, Jobs.
  function checkScanResults() {
    return withScanStateLock(() => {
      // The scans as every tab has them first: the Jobs page, opened directly, checks before the
      // app has restored them, and the first check is the one that asks about them all
      core.syncSharedState()
      // Trimmed once both are known
      core.saveHistory(scanHistory.value)
      core.sendPendingCancels()
      _listenToServer()
      core.resumeStartingScan()
      const firstCheck = !checkedSinceLoad
      checkedSinceLoad = true
      for (const doneScanTask of _doneScans())
        if (firstCheck || !doneScanTask.expiresAt) void _checkDoneScan(doneScanTask.jobExternalId)
      // The jobs of other browsers, after the restore (never awaited). What the first check finds is
      // not news for the cog: the user opened the page to see it
      void core.askServerJobs({ foundAtOpen: firstCheck })
    })
  }

  // What the page can't predict (a server restart, another browser's scan) may have changed results
  function _askAboutDoneScans() {
    for (const doneScanTask of _doneScans()) void _checkDoneScan(doneScanTask.jobExternalId)
  }

  // A new job of the folder just started: the server replaced its earlier scans at that start, and
  // asks it to say so (it is not concluded here)
  function _askAboutFolderDoneScans(folderId: number) {
    for (const doneScanTask of _doneScans())
      if (doneScanTask.rootFolderId === folderId) void _checkDoneScan(doneScanTask.jobExternalId)
  }

  // Set up once for the app: a SignalR reconnection (the server may have restarted), a scan ending
  // (any: it may have replaced the results of an older one), and the tab shown again (its timers
  // were held back)
  let listening = false

  let connectionLost = false

  const stopListening: Array<() => void> = []

  function _listenToServer() {
    // Disposed: nothing would remove what it set up now
    if (listening || core.disposed) return
    listening = true
    const disconnected = signalRService.onDisconnected(() => {
      connectionLost = true
    })
    const connected = signalRService.onConnected(() => {
      // The first connection is no news; one after a loss may follow a restart
      if (!connectionLost) return
      connectionLost = false
      core.resumeStartingScan()
      _askAboutDoneScans()
      void core.askServerJobs()
      // A restart is how the server loses the results the rows came from
      void core.recheckShownFolder()
      void withScanStateLock(() => {
        core.syncSharedState()
        core.sendPendingCancels()
      })
    })
    const scanEnded = signalRService.onUnmatchedScanComplete(() => {
      _askAboutDoneScans()
      void core.askServerJobs()
    })
    // The server says a job it holds was replaced or expired: the scan takes that state, as it would
    // from the answer to a status question
    const jobChanged = signalRService.onUnmatchedScanJobChanged((change) => {
      // A job of another browser created or started: no done scan changes
      if (change.status === 'Queued' || change.status === 'Processing') {
        void core
          .jobStartedElsewhere(change)
          .catch((startError) =>
            logger.debug('[libraryImport] Failed to apply a job started elsewhere:', startError),
          )
        return
      }
      const patch = endedScanPatch(
        change.status === 'Replaced'
          ? { kind: 'replaced', replacedBy: change.replacedBy }
          : { kind: 'expired' },
        false,
        new Date().toISOString(),
      )
      void _updateDoneScan(change.jobExternalId, patch)
    })
    // Another tab changed the scans: this one follows
    const otherTabChanged = onScanStateChanged(() => core.syncSharedState())
    stopListening.push(disconnected, connected, scanEnded, jobChanged, otherTabChanged)
    if (typeof document !== 'undefined') {
      // Its memory may be old (storage events can be missed while hidden), the cancels held back
      // while hidden go now, and a start left starting is asked about without waiting for its
      // timer. The round lists the jobs the server holds, and asks about the done scans it dropped
      const shown = () => {
        if (document.hidden) return
        void withScanStateLock(() => {
          core.syncSharedState()
          core.sendPendingCancels()
          core.resumeStartingScan()
        })
        void _runRound()
        void core.recheckShownFolder()
      }
      document.addEventListener('visibilitychange', shown)
      stopListening.push(() => document.removeEventListener('visibilitychange', shown))
    }
    // Nothing is asked of a tab nobody sees: it makes a round when it is shown again
    const roundTimer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) void _runRound()
    }, SCAN_ROUND_INTERVAL_MS)
    stopListening.push(() => clearInterval(roundTimer))
  }

  // The safety net under the server's events (a restart, a lost event): the jobs the server holds are
  // listed, and each done scan missing from the list is asked about. One round at a time
  let roundRunning = false

  async function _runRound() {
    if (roundRunning) return
    roundRunning = true
    try {
      const listedIds = await core.askServerJobs()
      // A server that did not answer says nothing about the scans
      if (!listedIds) return
      await withScanStateLock(() => {
        if (core.disposed) return
        core.syncSharedState()
        for (const doneScanTask of _doneScans())
          if (!listedIds.has(doneScanTask.jobExternalId))
            void _checkDoneScan(doneScanTask.jobExternalId)
      })
    } finally {
      roundRunning = false
    }
  }

  const checkingResults = new Set<string>()

  async function _checkDoneScan(jobExternalId: string) {
    if (checkingResults.has(jobExternalId)) return
    checkingResults.add(jobExternalId)
    try {
      const statusAnswer = await apiService.getUnmatchedScanStatus(jobExternalId)
      const kind = serverStatusKind(statusAnswer.status)
      const endedAt = new Date().toISOString()
      // Completed: still there, and the server says until when. A job still queued or running can't
      // follow a done one: nothing is concluded from it
      if (kind === 'completed') {
        if (statusAnswer.expiresAt)
          await _updateDoneScan(jobExternalId, { expiresAt: statusAnswer.expiresAt })
        return
      }
      const patch =
        kind === 'failed'
          ? endedScanPatch(
              { kind, error: null, reason: statusAnswer.errorReason ?? 'scan-failed' },
              false,
              endedAt,
            )
          : kind === 'replaced'
            ? endedScanPatch({ kind, replacedBy: statusAnswer.replacedBy }, false, endedAt)
            : kind === 'canceled' || kind === 'expired'
              ? endedScanPatch({ kind }, false, endedAt)
              : null
      if (patch) await _updateDoneScan(jobExternalId, patch)
    } catch (statusError) {
      // The server has no trace of it
      if ((statusError as { status?: number })?.status === HTTP_NOT_FOUND)
        await _updateDoneScan(
          jobExternalId,
          endedScanPatch({ kind: 'invalid' }, false, new Date().toISOString()),
        )
    } finally {
      checkingResults.delete(jobExternalId)
    }
  }

  // Under the lock, on the scans read fresh: only a scan still done is changed (another tab may have
  // ended or erased it meanwhile). A scan the server replaced: when its folder is the one shown, the
  // server is asked what it holds now (the newer scan's results, staged like any change; nothing when
  // the newer scan only started: the server dropped the old results then)
  function _updateDoneScan(jobExternalId: string, patch: Partial<LibraryImportScanTask>) {
    return withScanStateLock(() => {
      // Disposed while it waited for the lock: it writes nothing, and loads no folder
      if (core.disposed) return
      core.syncSharedState()
      const doneScanTask = core.scanOf(jobExternalId)
      if (doneScanTask?.status !== 'done') return
      core.patchScan(jobExternalId, patch)
      // The server dropped what the rows may come from: it says whether it still has them
      if (
        (patch.status === 'invalid' || patch.status === 'expired') &&
        core.context.rootFolderId.value === doneScanTask.rootFolderId
      )
        void core.recheckShownFolder()
      if (
        patch.status === 'replaced' &&
        core.context.rootFolderId.value === doneScanTask.rootFolderId &&
        !core.folderIsBeingScanned(doneScanTask.rootFolderId)
      )
        void core.recheckShownFolder({ replaced: true })
    })
  }

  core.askFolderDoneScans = _askAboutFolderDoneScans
  core.listenToServer = _listenToServer
  onScopeDispose(() => {
    for (const stop of stopListening.splice(0)) stop()
    listening = false
  })
  return { checkScanResults }
}
