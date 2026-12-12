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
import { withScanStateLock } from '@/utils/libraryImportScanStorage'

// Per tab (so it survives a reload of the tab, but a new tab or browser expects nothing): for each
// folder, when the scan whose results the user last saw on Library Import finished
const SEEN_RESULTS_KEY = 'listenarr.libraryImport.seenResults.v1'

function loadSeenResults(): Record<string, string> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SEEN_RESULTS_KEY) ?? '{}')
    return saved && typeof saved === 'object' ? saved : {}
  } catch {
    return {}
  }
}

function saveSeenResult(folderId: number, lastScannedAt: string) {
  try {
    sessionStorage.setItem(
      SEEN_RESULTS_KEY,
      JSON.stringify({ ...loadSeenResults(), [folderId]: lastScannedAt }),
    )
  } catch {
    /* non-fatal: the user is just not told next time */
  }
}

// What to do with the results shown when the user sees them: nothing, remember them as seen, or
// tell him they are newer than the ones he last saw
type SeenDecision = 'nothing' | 'remember' | 'tell'

// What the user last saw of each folder's results, and the moment he sees them again. A scan
// another browser ran can land while the tab is hidden or the user is on another page: the results
// are shown plainly then, and the change is played (loading, fade, toast) when he comes back
export function installSeenResults(core: ScanTaskCore, resultsBeingApplied: Ref<boolean>) {
  const { context } = core

  // Library Import is the page open: the store keeps its folder and rows after the page is left
  const pageShown = ref(false)

  const tabIsHidden = () => typeof document !== 'undefined' && document.hidden
  core.isSeen = () => pageShown.value && !tabIsHidden()

  function _rememberSeenResults(folderId: number) {
    if (context.lastScannedAt.value) saveSeenResult(folderId, context.lastScannedAt.value)
  }

  // Results of a scan this browser started: it showed them as its own, they are not news
  function _shownResultsAreOwn(folderId: number, shownAt: number): boolean {
    return [core.scanTask.value, ...core.scanHistory.value].some(
      (scan) =>
        !!scan &&
        !scan.startedElsewhere &&
        scan.status === 'done' &&
        scan.rootFolderId === folderId &&
        Date.parse(scan.finishedAt ?? '') === shownAt,
    )
  }

  // Under the lock, the scans synced
  function _decide(folderId: number): SeenDecision {
    const shownAt = Date.parse(context.lastScannedAt.value ?? '')
    if (Number.isNaN(shownAt)) return 'nothing'
    const seenAt = Date.parse(loadSeenResults()[folderId] ?? '')
    // The first time the folder is seen in this tab, nothing is new
    if (Number.isNaN(seenAt) || _shownResultsAreOwn(folderId, shownAt)) return 'remember'
    return shownAt > seenAt ? 'tell' : 'nothing'
  }

  const canBeSeen = (folderId: number) =>
    core.isSeen() &&
    context.rootFolderId.value === folderId &&
    context.resultsLoaded.value &&
    !context.matching.value &&
    !resultsBeingApplied.value &&
    !core.folderIsBeingScanned(folderId)

  async function _checkSeenResults() {
    const folderId = context.rootFolderId.value
    if (folderId === null) return
    core.announceClearedUnseen(folderId)
    if (!canBeSeen(folderId)) return
    const decision = await withScanStateLock(() => {
      if (core.disposed) return 'nothing'
      core.syncSharedState()
      return canBeSeen(folderId) ? _decide(folderId) : 'nothing'
    })
    if (core.disposed) return
    if (decision === 'remember') _rememberSeenResults(folderId)
    else if (decision === 'tell') void core.replayNewerResults(folderId)
  }

  watch(
    [
      context.rootFolderId,
      context.lastScannedAt,
      context.resultsLoaded,
      context.matching,
      resultsBeingApplied,
      pageShown,
    ],
    () => void _checkSeenResults(),
  )
  // A tab shown again
  const shown = () => void _checkSeenResults()
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', shown)
  onScopeDispose(() => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', shown)
  })

  core.rememberSeenResults = _rememberSeenResults
  return {
    // Library Import opened (or left): called by the page
    setPageShown: (shownNow: boolean) => {
      pageShown.value = shownNow
    },
  }
}
