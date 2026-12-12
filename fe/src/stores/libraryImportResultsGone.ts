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
import { onScopeDispose, ref, watch } from 'vue'
import { apiService } from '@/services/api'
import { useToast } from '@/services/toastService'
import { RESULTS_NOTICE_MS, RESULTS_NOTICE_TITLE } from '@/stores/libraryImportNewerResults'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import type { SavedUnmatchedResponse } from '@/types'
import { logger } from '@/utils/logger'

// The server keeps the scan results in memory only: after a restart, or once they expired, it has
// none, while a tab may still show the rows it loaded before. The rows a tab shows are always the
// server's current results for the folder: asked when the connection comes back (how a restart
// shows), when the tab is shown again, and when the scan behind the rows turns invalid or expired.
// No results: the rows go and the page says so; newer ones: the newer-results flow; the same: nothing
export function installResultsGone(core: ScanTaskCore, resultsBeingApplied: Ref<boolean>) {
  const { context } = core

  // The folder whose rows were cleared because the server has no results for it. The view shows its
  // "Results no longer available" panel while the folder still has none
  const resultsGoneFolderId = ref<number | null>(null)

  // Folders cleared while nobody saw the page: told when the user sees the folder again (per tab,
  // in memory: a reload of the tab shows the folder as it is)
  const clearedUnseen = new Set<number>()

  // One question at a time: another moment asking meanwhile has it asked once more after
  let asking = false
  let askAgain = false
  // Start Matching works on the rows: they are left alone until it ends, then the server is asked
  let waitingForMatching = false
  // Results are already on their way to the rows (a newer scan's): they bring the server's answer,
  // and the question is asked once they are there
  let waitingForResults = false

  async function recheckShownFolder(): Promise<void> {
    if (core.disposed) return
    if (asking) {
      askAgain = true
      return
    }
    const folderId = context.rootFolderId.value
    // Nothing is shown to compare, or this browser scans the folder (its rows stay until it ends)
    if (folderId === null || !context.hasRows.value || core.folderIsBeingScanned(folderId)) return
    if (context.matching.value) {
      waitingForMatching = true
      return
    }
    if (resultsBeingApplied.value) {
      waitingForResults = true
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
        _applyServerResults(folderId, shownAt, saved)
      })
    } catch (askError) {
      // The rows stay: nothing is concluded from a server that does not answer
      logger.debug('[libraryImport] Failed to ask the server for the folder results:', askError)
    } finally {
      asking = false
    }
    if (askAgain) {
      askAgain = false
      void recheckShownFolder()
    }
  }

  // Under the lock, the scans synced
  function _applyServerResults(
    folderId: number,
    shownAt: string | null,
    saved: SavedUnmatchedResponse,
  ) {
    // A past scan that found nothing is a result too: only no items and no scan time is "none"
    if (saved.items.length === 0 && !saved.lastScannedAt) {
      _clearRows(folderId, shownAt)
      return
    }
    const serverAt = Date.parse(saved.lastScannedAt ?? '')
    const rowsAt = Date.parse(shownAt ?? '')
    if (!Number.isNaN(serverAt) && (Number.isNaN(rowsAt) || serverAt > rowsAt))
      core.showNewerResults(folderId)
  }

  const _goneNotice = (folderId: number) =>
    `The results of ${core.folderLabels(folderId).folderName ?? 'root folder'} are no longer on the server`

  function _clearNow(folderId: number) {
    context.clearResults(folderId)
    resultsGoneFolderId.value = folderId
  }

  // The user who sees the page watches the rows fade out; a page nobody sees is cleared plainly and
  // the user is told when he sees the folder again
  function _clearRows(folderId: number, shownAt: string | null) {
    if (!core.isSeen()) {
      _clearNow(folderId)
      clearedUnseen.add(folderId)
      return
    }
    void core.playRefresh(folderId, async () => {
      if (context.lastScannedAt.value !== shownAt) return null
      _clearNow(folderId)
      return _goneNotice(folderId)
    })
  }

  // The user sees the folder again: told once what happened while he did not see it
  function announceClearedUnseen(folderId: number) {
    if (!core.isSeen() || !clearedUnseen.delete(folderId)) return
    useToast().info(RESULTS_NOTICE_TITLE, _goneNotice(folderId), RESULTS_NOTICE_MS)
  }

  watch(context.matching, (matching) => {
    if (matching || !waitingForMatching) return
    waitingForMatching = false
    void recheckShownFolder()
  })
  watch(resultsBeingApplied, (applying) => {
    if (applying || !waitingForResults) return
    waitingForResults = false
    void recheckShownFolder()
  })
  // Another folder shown, or results back in the rows: the panel has nothing to say
  watch(context.rootFolderId, (folderId) => {
    if (resultsGoneFolderId.value !== folderId) resultsGoneFolderId.value = null
    for (const cleared of [...clearedUnseen])
      if (cleared !== folderId) clearedUnseen.delete(cleared)
  })
  watch(context.resultsLoaded, (loaded) => {
    if (loaded) resultsGoneFolderId.value = null
  })

  core.recheckShownFolder = recheckShownFolder
  core.announceClearedUnseen = announceClearedUnseen
  onScopeDispose(() => {
    waitingForMatching = false
    waitingForResults = false
    askAgain = false
    clearedUnseen.clear()
  })
  return { resultsGoneFolderId }
}
