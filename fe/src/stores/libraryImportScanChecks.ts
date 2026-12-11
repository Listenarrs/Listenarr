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
import { onScanStateChanged, withScanStateLock } from '@/utils/libraryImportScanStorage'
import { type LibraryImportScanTask, MAX_TIMER_DELAY_MS } from '@/utils/libraryImportScanTask'

// Keeping the scans in step with the server: which still have their results, their expiry, and
// the events (a reconnection, a scan another browser ended, the tab shown again)
export function installScanChecks(core: ScanTaskCore) {
  const { scanTask, scanHistory } = core

  // The scans whose results the page offers, and so watches: the latest finished scan of each
  // folder while the server is thought to have its results. A failed or canceled scan, or one that
  // found nothing, has none to lose; an older or gone one is stale and can't change any
  // more: never asked about.
  function _watchedScans(): LibraryImportScanTask[] {
    const seen = new Set<number>()
    const watched: LibraryImportScanTask[] = []
    for (const keptScanTask of [
      ...(scanTask.value ? [scanTask.value] : []),
      ...scanHistory.value,
    ]) {
      if (seen.has(keptScanTask.rootFolderId)) continue
      seen.add(keptScanTask.rootFolderId)
      const hasResults = keptScanTask.status === 'done' && keptScanTask.itemCount !== 0
      if (hasResults && !keptScanTask.resultsGone && !keptScanTask.stale) watched.push(keptScanTask)
    }
    return watched
  }

  let checkedSinceLoad = false

  // The server keeps a scan's results until they expire, it restarts, or a newer scan of the folder
  // completes (in another tab). The expiry comes with the server's answers and passes without
  // asking. The first check of a page load asks about every watched scan: the server may have
  // restarted while the page was closed or reloading, which no reconnection tells. Later checks
  // ask only about a scan whose expiry is unknown. Called when the scans are restored: app start,
  // Library Import, Jobs.
  function checkScanResults() {
    void withScanStateLock(() => {
      // The scans as every tab has them first: the Jobs page, opened directly, checks before the
      // app has restored them, and the first check is the one that asks about them all
      core.syncSharedState()
      // Trimmed once both are known: the current scan makes older ones of its folder stale
      core.saveHistory(scanHistory.value)
      core.sendUnconfirmedCancels()
      _listenToServer()
      core.resumeStartingScan()
      _expireDueScans()
      const firstCheck = !checkedSinceLoad
      checkedSinceLoad = true
      for (const watchedScanTask of _watchedScans())
        if (firstCheck || !watchedScanTask.resultsExpireAt)
          void _checkResultsOf(watchedScanTask.jobExternalId)
      _armExpiryTimer()
    })
  }

  // What the page can't predict (a server restart, another tab's scan) may have removed results
  function _askAboutWatchedScans() {
    for (const watchedScanTask of _watchedScans())
      void _checkResultsOf(watchedScanTask.jobExternalId)
  }

  // Set up once for the app: a SignalR reconnection (the server may have restarted), a scan this
  // browser doesn't know ending (another browser's), and the tab shown again (its timers were held
  // back)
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
      _askAboutWatchedScans()
      void withScanStateLock(() => {
        core.syncSharedState()
        core.sendUnconfirmedCancels()
      })
    })
    const scanEnded = signalRService.onUnmatchedScanComplete(({ jobExternalId }) => {
      const isSessionJob = [scanTask.value, ...scanHistory.value].some(
        (keptScanTask) => !!keptScanTask && keptScanTask.jobExternalId === jobExternalId,
      )
      if (!isSessionJob) _askAboutWatchedScans()
    })
    // Another tab changed the scans: this one follows
    const otherTabChanged = onScanStateChanged(() => core.syncSharedState())
    stopListening.push(disconnected, connected, scanEnded, otherTabChanged)
    if (typeof document !== 'undefined') {
      // Its memory may be old (storage events can be missed while hidden), and the cancels it held
      // back while hidden go now
      const shown = () => {
        if (document.hidden) return
        void withScanStateLock(() => {
          core.syncSharedState()
          _expireDueScans()
          core.sendUnconfirmedCancels()
        })
      }
      document.addEventListener('visibilitychange', shown)
      stopListening.push(() => document.removeEventListener('visibilitychange', shown))
    }
  }

  const checkingResults = new Set<string>()

  async function _checkResultsOf(jobExternalId: string) {
    if (checkingResults.has(jobExternalId)) return
    checkingResults.add(jobExternalId)
    try {
      const { expiresAt } = await apiService.getUnmatchedScanStatus(jobExternalId)
      if (expiresAt) await core.updateScan(jobExternalId, { resultsExpireAt: expiresAt })
    } catch (statusError) {
      if ((statusError as { status?: number })?.status === HTTP_NOT_FOUND)
        await core.updateScan(jobExternalId, { resultsGone: true })
    } finally {
      checkingResults.delete(jobExternalId)
    }
  }

  // Under the lock, on the scans read fresh
  function _expireDueScans() {
    const now = Date.now()
    for (const watchedScanTask of _watchedScans())
      if (watchedScanTask.resultsExpireAt && Date.parse(watchedScanTask.resultsExpireAt) <= now)
        core.patchScan(watchedScanTask.jobExternalId, { resultsGone: true })
  }

  function _expireDueScansShared() {
    return withScanStateLock(() => {
      core.syncSharedState()
      _expireDueScans()
    })
  }

  // One timer, for the next expiry among the watched scans; set again whenever the scans change
  let expiryTimer: ReturnType<typeof setTimeout> | null = null

  function _armExpiryTimer() {
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = null
    if (core.disposed) return
    // An unreadable expiry is left out rather than disabling the others
    const nextExpiry = Math.min(
      ..._watchedScans().map(
        (watchedScanTask) => Date.parse(watchedScanTask.resultsExpireAt ?? '') || Infinity,
      ),
    )
    if (!Number.isFinite(nextExpiry)) return
    expiryTimer = setTimeout(
      () => {
        expiryTimer = null
        // Its sync arms the timer again
        void _expireDueScansShared()
      },
      // A browser fires a longer delay at once: the timer then just waits again
      Math.min(Math.max(0, nextExpiry - Date.now()), MAX_TIMER_DELAY_MS),
    )
  }

  core.armExpiryTimer = _armExpiryTimer
  core.listenToServer = _listenToServer
  onScopeDispose(() => {
    for (const stop of stopListening.splice(0)) stop()
    listening = false
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = null
  })
  return { checkScanResults }
}
