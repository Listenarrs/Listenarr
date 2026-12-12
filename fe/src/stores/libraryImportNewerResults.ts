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
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useToast } from '@/services/toastService'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import type { LibraryImportScanTask } from '@/utils/libraryImportScanTask'

// How long the old rows fade out before the newer results replace them (the view's CSS reads it)
export const NEWER_RESULTS_FADE_MS = 300
// How long the toast stays: long enough to read a sentence
const NEWER_RESULTS_NOTICE_MS = 10_000
const NEWER_RESULTS_NOTICE_TITLE = 'Library Import'

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

// A scan another browser ran on the folder shown can finish after the rows were loaded. The user
// who sees the page is shown the change: the rows fade out, the folder's saved results are loaded
// again (keeping the matches already made) and a toast says so. Start Matching works on the rows,
// so it is waited for first. A page nobody sees gets the rows plainly, with no toast (the change
// is played when the user sees it: modules/seenResults). Scans of this browser are not concerned:
// they replace the rows as they always did
export function installNewerResults(core: ScanTaskCore) {
  const { context, scanHistory } = core

  // The folder and job waiting for matching to end. Not saved: a reload shows the saved results
  // anyway
  const pending = ref<{ folderId: number; jobExternalId: string } | null>(null)

  // The rows are being replaced: the view fades them out and shows a spinner meanwhile
  const refreshingResults = ref(false)
  // Only the latest refresh goes on: a folder shown or an own scan started ends the one running
  let refreshing = 0
  let refreshingFolderId: number | null = null

  // The newest scan from another browser that finished after the results shown, if the folder shown
  // is not being scanned by this browser (its rows stay until its scan ends)
  function _newerScanOf(folderId: number): LibraryImportScanTask | undefined {
    if (core.folderIsBeingScanned(folderId)) return undefined
    const shownAt = Date.parse(context.lastScannedAt.value ?? '')
    const finishedAfterShown = (scan: LibraryImportScanTask) => {
      const finishedAt = Date.parse(scan.finishedAt ?? '')
      return Number.isNaN(shownAt) ? !Number.isNaN(finishedAt) : finishedAt > shownAt
    }
    return scanHistory.value
      .filter(
        (scan) =>
          scan.startedElsewhere &&
          scan.status === 'done' &&
          scan.rootFolderId === folderId &&
          finishedAfterShown(scan),
      )
      .sort((left, right) => Date.parse(right.finishedAt!) - Date.parse(left.finishedAt!))[0]
  }

  // Under the lock, after the scans were synced: a scan this page just learnt of may have finished
  // after the results shown. Nothing happens for a scan found when the page opened (the folder's
  // saved results are loaded after it)
  function _noticeNewerResults() {
    const folderId = context.rootFolderId.value
    const newerScan = folderId === null ? undefined : _newerScanOf(folderId)
    if (folderId === null || !newerScan) {
      pending.value = null
      return
    }
    if (context.matching.value) {
      pending.value = { folderId, jobExternalId: newerScan.jobExternalId }
      return
    }
    pending.value = null
    _showNewerResults(folderId)
  }

  // The page seen, with rows to replace, shows the change. One nobody sees, or with no rows to fade
  // out (the user waited for the scan to end), loads them plainly
  function _showNewerResults(folderId: number) {
    if (core.isSeen() && context.hasRows.value) void _refreshWithFade(folderId, false)
    else void _loadPlainly(folderId)
  }

  // Plain loads on their way: what they bring is remembered as seen before anyone asks whether it
  // is news (modules/seenResults waits for them)
  const plainLoads = ref(0)

  function _loadPlainly(folderId: number) {
    ++plainLoads.value
    void context
      .loadFolder(folderId)
      .then(() => {
        // Seen as they arrived: nothing is played when the page is seen again
        if (core.isSeen() && !core.disposed) core.rememberSeenResults(folderId)
      })
      .finally(() => --plainLoads.value)
  }

  // What outdates a wait or a refresh: another folder shown, an own scan of the folder started, or
  // the scan no longer newer than the results (replaced, erased)
  function _stillWanted(folderId: number, jobExternalId?: string): boolean {
    if (context.rootFolderId.value !== folderId) return false
    const newerScan = _newerScanOf(folderId)
    return jobExternalId ? !!newerScan : !core.folderIsBeingScanned(folderId)
  }

  let fadeTimer: ReturnType<typeof setTimeout> | null = null
  let endFade: (() => void) | null = null

  function _fadeOut(): Promise<void> {
    if (prefersReducedMotion()) return Promise.resolve()
    return new Promise((resolve) => {
      endFade = resolve
      fadeTimer = setTimeout(() => {
        fadeTimer = null
        endFade = null
        resolve()
      }, NEWER_RESULTS_FADE_MS)
    })
  }

  function _stopFade() {
    if (fadeTimer) clearTimeout(fadeTimer)
    fadeTimer = null
    endFade?.()
    endFade = null
  }

  function _endRefresh() {
    ++refreshing
    refreshingResults.value = false
    _stopFade()
  }

  // Matching ended: the lock and a fresh read of the scans first. Nothing is awaited under the lock
  async function _showAfterMatching() {
    const waiting = pending.value
    if (!waiting) return
    pending.value = null
    const stillNewer = await withScanStateLock(() => {
      if (core.disposed) return false
      core.syncSharedState()
      return _stillWanted(waiting.folderId, waiting.jobExternalId)
    })
    if (!stillNewer || core.disposed) return
    _showNewerResults(waiting.folderId)
  }

  // The rows fade out, the folder's saved results are loaded, and the user is told that they are
  // newer. Results already shown plainly (told: they were, while nobody saw the page) are loaded
  // again for the effect, and told too
  async function _refreshWithFade(folderId: number, alreadyShown: boolean) {
    const refresh = ++refreshing
    const outdated = () => refresh !== refreshing || core.disposed || !_stillWanted(folderId)
    refreshingFolderId = folderId
    refreshingResults.value = true
    try {
      await _fadeOut()
      if (outdated()) return
      const shownAt = context.lastScannedAt.value
      await context.loadFolder(folderId)
      // The load keeps the rows when it fails: nothing is said then
      if (outdated() || (!alreadyShown && context.lastScannedAt.value === shownAt)) return
      core.rememberSeenResults(folderId)
      const folderName = core.folderLabels(folderId).folderName ?? 'root folder'
      useToast().info(
        NEWER_RESULTS_NOTICE_TITLE,
        `Newer scan results received for ${folderName}`,
        NEWER_RESULTS_NOTICE_MS,
      )
    } finally {
      if (refresh === refreshing) refreshingResults.value = false
    }
  }

  // Watchers live in the store's scope: they stop with it
  watch([context.rootFolderId, context.matching, scanHistory, core.scanTask], () => {
    if (core.disposed) return
    if (refreshingResults.value && !_stillWanted(refreshingFolderId!)) _endRefresh()
    const waiting = pending.value
    if (!waiting) return
    if (!_stillWanted(waiting.folderId, waiting.jobExternalId)) pending.value = null
    else if (!context.matching.value) void _showAfterMatching()
  })

  core.noticeNewerResults = _noticeNewerResults
  core.replayNewerResults = (folderId) => _refreshWithFade(folderId, true)
  onScopeDispose(() => {
    pending.value = null
    _endRefresh()
  })
  // Results are on their way to the rows, with the user watching or not
  const resultsBeingApplied = computed(() => refreshingResults.value || plainLoads.value > 0)
  return { refreshingResults, resultsBeingApplied }
}
