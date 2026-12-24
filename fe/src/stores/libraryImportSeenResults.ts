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
import { computed, onScopeDispose, ref } from 'vue'
import type { ResultsAreaKind, ResultsAreaState } from '@/utils/libraryImportResultsArea'

// Per tab (so it survives a reload of the tab, but a new tab or browser expects nothing): for each
// folder, the state of the results area the user last saw on Library Import. The version moved to 2
// when it grew from the time of the results to the whole state
const SEEN_RESULTS_KEY = 'listenarr.libraryImport.seenResults.v2'

const KINDS: readonly ResultsAreaKind[] = [
  'none',
  'rows',
  'empty',
  'gone',
  'failed',
  'canceled',
  'scanning',
]

function isSavedState(saved: unknown): saved is ResultsAreaState {
  const state = saved as Partial<ResultsAreaState> | null
  return (
    !!state &&
    typeof state === 'object' &&
    KINDS.includes(state.kind as ResultsAreaKind) &&
    (state.scanId === null || typeof state.scanId === 'string') &&
    (state.at === null || typeof state.at === 'number')
  )
}

function loadSeenAreas(): Record<string, unknown> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SEEN_RESULTS_KEY) ?? '{}')
    return saved && typeof saved === 'object' ? saved : {}
  } catch {
    return {}
  }
}

// What the user last saw of each folder's results area, and whether he is looking: Library Import
// open in a tab that is visible. What changed meanwhile is played to him when he sees it again
export function installSeenResults(core: ScanTaskCore) {
  // Library Import is the page open: the store keeps its folder and rows after the page is left
  const pageShown = ref(false)
  // Bumped when the tab is shown or hidden: the document's own flag is not reactive, and is the one
  // read (a tab may be hidden before the event comes)
  const tabChanges = ref(0)
  const tabIsHidden = () => typeof document !== 'undefined' && document.hidden

  core.isSeen = () => pageShown.value && !tabIsHidden()
  core.seenArea = (folderId) => {
    const saved = loadSeenAreas()[folderId]
    return isSavedState(saved) ? saved : null
  }
  core.rememberArea = (folderId, state) => {
    try {
      sessionStorage.setItem(
        SEEN_RESULTS_KEY,
        JSON.stringify({ ...loadSeenAreas(), [folderId]: state }),
      )
    } catch {
      /* non-fatal: the user is just not told next time */
    }
  }

  const visibilityChanged = () => {
    ++tabChanges.value
  }
  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', visibilityChanged)
  onScopeDispose(() => {
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', visibilityChanged)
  })

  return {
    pageShown,
    tabChanges,
    // Whether the user is looking, as something to watch (isSeen reads the document, which is not
    // reactive): the job notifications read what he watches
    resultsSeen: computed(() => {
      void tabChanges.value
      return core.isSeen()
    }),
    // Library Import opened (or left): called by the page
    setPageShown: (shownNow: boolean) => {
      pageShown.value = shownNow
    },
  }
}
