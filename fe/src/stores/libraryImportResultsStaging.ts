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
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { useToast } from '@/services/toastService'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  isOwnResultsArea,
  isWaitingElsewhere,
  type PendingResultsChange,
  type ResultsAreaState,
  resultsAreaNotice,
  resultsAreaOf,
  sameResultsArea,
} from '@/utils/libraryImportResultsArea'
import { type LibraryImportScanTask, sessionScansNewestFirst } from '@/utils/libraryImportScanTask'

// How long what was shown fades out before the new state replaces it (the view's CSS reads it)
export const RESULTS_FADE_MS = 300
// How long the toast stays: long enough to read a sentence
export const RESULTS_NOTICE_MS = 10_000
export const RESULTS_NOTICE_TITLE = 'Library Import'

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Results to put in the rows (or take out) of a folder, known but not applied yet
export type StagedChange = PendingResultsChange & { folderId: number; scanId?: string | null }

// How the user is shown a change of the results area he did not cause (a scan another browser ran, a
// server that lost the results): a spinner, what was shown fades out, the new state, a toast saying
// what changed. A page nobody sees gets the change plainly, and the user is shown it when he sees
// the folder again (what he last saw is remembered per tab, modules/seenResults). Start Matching
// works on the rows, so it is waited for first. What the user does himself (his own scans, their
// end or cancel, opening a folder) is never staged
export function installResultsStaging(
  core: ScanTaskCore,
  seen: { pageShown: Ref<boolean>; tabChanges: Ref<number> },
) {
  const { context, scanHistory } = core

  // What the view shows: the live state, but for a change waiting to be staged or being staged
  const shown = ref<ResultsAreaState | null>(null)
  // The folder whose rows were cleared because the server has no results for it
  const resultsGoneFolderId = ref<number | null>(null)
  // Results waiting for Start Matching, the fade or the load. Not saved: a reload shows the saved
  // results anyway
  const pending = ref<(StagedChange & { scanId: string | null }) | null>(null)
  // The area is being changed: the view fades it out and shows a spinner meanwhile
  const refreshingResults = ref(false)
  // Counts the changes played: the area is looked at again after each
  const flightsEnded = ref(0)

  const liveArea = computed<ResultsAreaState | null>(() => {
    const folderId = context.rootFolderId.value
    if (folderId === null) return null
    return resultsAreaOf({
      folderId,
      rowCount: context.hasRows.value ? 1 : 0,
      resultsLoaded: context.resultsLoaded.value,
      rowsScannedAt: context.lastScannedAt.value,
      goneFolderId: resultsGoneFolderId.value,
      ownScan: core.scanTask.value,
      scans: sessionScansNewestFirst(core.scanTask.value, scanHistory.value),
      pending: pending.value?.folderId === folderId ? pending.value : null,
    })
  })
  const scansNow = () => sessionScansNewestFirst(core.scanTask.value, scanHistory.value)

  // The newest scan from another browser that finished after the results shown, if the folder is not
  // being scanned by this browser (its rows stay until its scan ends)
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
  function noticeNewerResults() {
    const folderId = context.rootFolderId.value
    const newerScan = folderId === null ? undefined : _newerScanOf(folderId)
    if (folderId === null || !newerScan) {
      // What the scans said is no longer so; what the server said stays
      if (pending.value?.scanId) pending.value = null
      return
    }
    pending.value = {
      folderId,
      change: 'load',
      at: Date.parse(newerScan.finishedAt!),
      itemCount: newerScan.itemCount,
      scanId: newerScan.jobExternalId,
    }
  }

  // What the server said of the folder shown (modules/resultsGone): its results are newer, or gone
  function stageResultsChange(change: StagedChange) {
    if (
      context.rootFolderId.value !== change.folderId ||
      core.folderIsBeingScanned(change.folderId)
    )
      return
    pending.value = { ...change, scanId: null }
  }

  // What outdates a wait: another folder shown, or a scan no longer newer than the results (replaced,
  // erased, or this browser scanning the folder: its rows stay until its scan ends)
  function _pendingStillWanted(waiting: NonNullable<typeof pending.value>): boolean {
    if (context.rootFolderId.value !== waiting.folderId) return false
    return waiting.scanId ? !!_newerScanOf(waiting.folderId) : true
  }

  // One change plays at a time; its number says whether it is still the one
  let flightSeq = 0
  let activeFlight = 0
  let flightFolderId: number | null = null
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
      }, RESULTS_FADE_MS)
    })
  }

  function _stopFade() {
    if (fadeTimer) clearTimeout(fadeTimer)
    fadeTimer = null
    endFade?.()
    endFade = null
  }

  function _endFlight() {
    activeFlight = 0
    refreshingResults.value = false
    _stopFade()
  }

  // What the change applied already brought: the same change, or results no newer than the ones
  // loaded (the server said it again while they were on their way)
  function _covers(applied: StagedChange | null, waiting: StagedChange | null): boolean {
    if (!applied || !waiting) return false
    if (applied === waiting) return true
    if (applied.change === 'clear') return waiting.change === 'clear'
    return waiting.change === 'load' && waiting.at <= applied.at
  }

  async function _applyChange(change: StagedChange) {
    if (change.change === 'clear') {
      context.clearResults(change.folderId)
      resultsGoneFolderId.value = change.folderId
      return
    }
    // The folder's saved results, keeping the matches already made
    await context.loadFolder(change.folderId)
  }

  const _folderName = (folderId: number) => core.folderLabels(folderId).folderName ?? 'root folder'

  // plain: the change is made, nobody is shown it. staged: spinner, fade, the change, a toast when it
  // changed the area. replay: the same for a change already made while nobody looked
  async function _play(
    folderId: number,
    mode: 'plain' | 'staged' | 'replay',
    change: StagedChange | null,
    // The change waited for Start Matching: the scans are read fresh first, another tab may have
    // changed them meanwhile
    freshRead = false,
  ) {
    const mine = ++flightSeq
    activeFlight = mine
    flightFolderId = folderId
    const before = shown.value
    const outdated = () =>
      activeFlight !== mine || core.disposed || context.rootFolderId.value !== folderId
    try {
      if (freshRead) {
        // Nothing is awaited under the lock
        const stillWanted = await withScanStateLock(() => {
          if (core.disposed) return false
          core.syncSharedState()
          return !!pending.value && _pendingStillWanted(pending.value)
        })
        if (outdated()) return
        if (!stillWanted) {
          pending.value = null
          return
        }
      }
      if (mode !== 'plain') {
        refreshingResults.value = true
        await _fadeOut()
        if (outdated()) return
      }
      // Results that came while the area faded are the ones to show: only the final state is staged
      const applied = pending.value ?? change
      if (applied) await _applyChange(applied)
      if (outdated()) return
      if (_covers(applied, pending.value)) pending.value = null
      const after = liveArea.value
      shown.value = after
      if (!after) return
      if (core.isSeen()) core.rememberArea(folderId, after)
      const notice = resultsAreaNotice(after, _folderName(folderId), scansNow())
      if (mode !== 'plain' && notice && (mode === 'replay' || !sameResultsArea(before, after)))
        useToast().info(RESULTS_NOTICE_TITLE, notice, RESULTS_NOTICE_MS)
    } finally {
      if (activeFlight === mine) _endFlight()
      // What waited for the flight to end is looked at again
      ++flightsEnded.value
    }
  }

  const _showLive = (live: ResultsAreaState) => {
    if (!sameResultsArea(shown.value, live)) shown.value = live
  }

  let shownFolderId: number | null = null
  // The change waiting is waiting for Start Matching
  let waitedForMatching = false

  // Whenever the area may have changed, or the user may be looking: what is shown follows the live
  // state, except for a change that is staged. Runs before the view renders, so nothing flashes
  function _reconcile() {
    if (core.disposed) return
    const folderId = context.rootFolderId.value
    if (folderId !== shownFolderId) {
      _endFlight()
      shownFolderId = folderId
      shown.value = null
    }
    if (pending.value && !_pendingStillWanted(pending.value)) pending.value = null
    if (!pending.value) waitedForMatching = false
    // An own scan of the folder started: it is not a change to stage
    if (activeFlight && flightFolderId !== null && core.folderIsBeingScanned(flightFolderId))
      _endFlight()
    const live = liveArea.value
    if (!live || folderId === null || activeFlight) return
    const looking = core.isSeen() && shown.value !== null
    const remembered = core.seenArea(folderId)
    if (pending.value) {
      // The rows are Start Matching's: left alone until it ends
      if (context.matching.value) {
        waitedForMatching = true
        return
      }
      const freshRead = waitedForMatching
      waitedForMatching = false
      void _play(folderId, looking && remembered ? 'staged' : 'plain', pending.value, freshRead)
      return
    }
    // The folder is still being loaded: nothing is known of what it shows
    if (context.loadedFolderId.value !== folderId || !core.isSeen()) {
      _showLive(live)
      return
    }
    if (!remembered) {
      // The first visit of the folder in this tab: nothing is news
      _showLive(live)
      core.rememberArea(folderId, live)
      return
    }
    if (sameResultsArea(remembered, live) || isWaitingElsewhere(live, scansNow())) {
      _showLive(live)
      return
    }
    if (isOwnResultsArea(live, scansNow())) {
      _showLive(live)
      core.rememberArea(folderId, live)
      return
    }
    if (context.matching.value) return
    void _play(folderId, sameResultsArea(shown.value, live) ? 'replay' : 'staged', null)
  }

  // Another folder shown, or results back in the rows: the panel has nothing to say
  watch(context.rootFolderId, (folderId) => {
    if (resultsGoneFolderId.value !== folderId) resultsGoneFolderId.value = null
  })
  watch(context.resultsLoaded, (loaded) => {
    if (loaded) resultsGoneFolderId.value = null
  })
  // Watchers live in the store's scope: they stop with it
  watch(
    [
      liveArea,
      context.rootFolderId,
      context.matching,
      context.loadedFolderId,
      pending,
      refreshingResults,
      flightsEnded,
      seen.pageShown,
      seen.tabChanges,
    ],
    _reconcile,
    { flush: 'pre' },
  )

  core.noticeNewerResults = noticeNewerResults
  core.stageResultsChange = stageResultsChange
  onScopeDispose(() => {
    pending.value = null
    _endFlight()
  })
  return {
    resultsArea: shown,
    refreshingResults,
    resultsGoneFolderId,
    // A change is waiting or playing: the server is not asked meanwhile (it brings the same news)
    resultsBeingApplied: computed(() => refreshingResults.value || pending.value !== null),
  }
}
