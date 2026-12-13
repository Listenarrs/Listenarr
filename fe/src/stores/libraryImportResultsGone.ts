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
import type { Ref } from 'vue'
import type { ScanTaskCore } from '@/stores/libraryImportScanTasks'
import { onScopeDispose, watch } from 'vue'
import { apiService } from '@/services/api'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import type { SavedUnmatchedResponse } from '@/types'
import { logger } from '@/utils/logger'

// The server keeps the scan results in memory only: after a restart, or once they expired, it has
// none, while a tab may still show the rows it loaded before. The rows a tab shows are always the
// server's current results for the folder: asked when the connection comes back (how a restart
// shows), when the tab is shown again, and when the scan behind the rows turns invalid or expired.
// No results: the rows go and the page says so; newer ones: they are loaded; the same: nothing. What
// it finds is staged like any change the user did not cause (libraryImportResultsStaging)
export function installResultsGone(core: ScanTaskCore, resultsBeingApplied: Ref<boolean>) {
  const { context } = core

  // One question at a time: another moment asking meanwhile has it asked once more after
  let asking = false
  let askAgain = false
  let askAgainReplaced = false
  // Start Matching works on the rows: they are left alone until it ends, then the server is asked
  let waitingForMatching = false
  // Results are already on their way to the rows (a newer scan's): they bring the server's answer,
  // and the question is asked once they are there
  let waitingForResults = false
  // What the two waits above were asked for: a replaced scan's recheck is not a normal one
  let waitingReplaced = false

  // replaced: a scan of the folder was replaced by a newer one, which may only have started (the
  // server dropped the old results then): newer results are loaded, none is not a result
  async function recheckShownFolder(options: { replaced?: boolean } = {}): Promise<void> {
    if (core.disposed) return
    if (asking) {
      askAgain = true
      askAgainReplaced ||= options.replaced === true
      return
    }
    const folderId = context.rootFolderId.value
    // Nothing is shown to compare (no rows, and no results loaded: "all files are in your library" is
    // a result too), or this browser scans the folder (its rows stay until it ends)
    const showsResults = context.hasRows.value || context.resultsLoaded.value
    if (
      folderId === null ||
      (!showsResults && !options.replaced) ||
      core.folderIsBeingScanned(folderId)
    )
      return
    if (context.matching.value) {
      waitingForMatching = true
      waitingReplaced ||= options.replaced === true
      return
    }
    if (resultsBeingApplied.value) {
      waitingForResults = true
      waitingReplaced ||= options.replaced === true
      return
    }
    asking = true
    const shownAt = context.lastScannedAt.value
    try {
      const saved = await apiService.getSavedUnmatchedFiles(folderId)
      await withScanStateLock(() => {
        // Disposed while the server was asked, or the lock waited
        if (core.disposed) return
        core.syncSharedState()
        // The rows asked about are still the ones shown, and nothing keeps them meanwhile
        if (
          context.rootFolderId.value !== folderId ||
          context.lastScannedAt.value !== shownAt ||
          core.folderIsBeingScanned(folderId) ||
          context.matching.value
        )
          return
        _applyServerResults(folderId, shownAt, saved, options.replaced === true)
      })
    } catch (askError) {
      // The rows stay: nothing is concluded from a server that does not answer
      logger.debug('[libraryImport] Failed to ask the server for the folder results:', askError)
    } finally {
      asking = false
    }
    if (askAgain) {
      askAgain = false
      const replaced = askAgainReplaced
      askAgainReplaced = false
      void recheckShownFolder({ replaced })
    }
  }

  // Under the lock, the scans synced
  function _applyServerResults(
    folderId: number,
    shownAt: string | null,
    saved: SavedUnmatchedResponse,
    replaced = false,
  ) {
    // A past scan that found nothing is a result too: only no items and no scan time is "none"
    if (saved.items.length === 0 && !saved.lastScannedAt) {
      if (!replaced) core.stageResultsChange({ folderId, change: 'clear' })
      return
    }
    const serverAt = Date.parse(saved.lastScannedAt ?? '')
    const rowsAt = Date.parse(shownAt ?? '')
    // A replaced scan's results are the newer scan's, whatever time the server gives them
    const isNewer = replaced
      ? Number.isNaN(serverAt) || serverAt !== rowsAt
      : !Number.isNaN(serverAt) && (Number.isNaN(rowsAt) || serverAt > rowsAt)
    if (isNewer)
      core.stageResultsChange({
        folderId,
        change: 'load',
        at: Number.isNaN(serverAt) ? Date.now() : serverAt,
        itemCount: saved.items.length,
      })
  }

  function _takeWaitingReplaced() {
    const replaced = waitingReplaced
    waitingReplaced = false
    return replaced
  }

  watch(context.matching, (matching) => {
    if (matching || !waitingForMatching) return
    waitingForMatching = false
    void recheckShownFolder({ replaced: _takeWaitingReplaced() })
  })
  watch(resultsBeingApplied, (applying) => {
    if (applying || !waitingForResults) return
    waitingForResults = false
    void recheckShownFolder({ replaced: _takeWaitingReplaced() })
  })
  core.recheckShownFolder = recheckShownFolder
  onScopeDispose(() => {
    waitingForMatching = false
    waitingForResults = false
    waitingReplaced = false
    askAgain = false
    askAgainReplaced = false
  })
}
