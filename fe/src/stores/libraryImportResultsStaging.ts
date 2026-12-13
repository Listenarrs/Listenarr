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
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  isOwnResultsArea,
  isWaitingElsewhere,
  type PendingResultsChange,
  type ResultsAreaState,
  type ResultsLine,
  resultsAreaOf,
  folderLoadedReveal,
  resultsAreaReveal,
  sameResultsArea,
  scanningLine,
} from '@/utils/libraryImportResultsArea'
import {
  isActiveScanStatus,
  type LibraryImportScanTask,
  sessionScansNewestFirst,
} from '@/utils/libraryImportScanTask'
import { resultsReveal as revealTimings, returnHoldMs, revealMs } from '@/utils/resultsReveal'

// Results to put in the rows (or take out) of a folder, known but not applied yet
export type StagedChange = PendingResultsChange & { folderId: number; scanId?: string | null }

// How the user is shown a change of the results area he did not cause (a scan another browser ran, a
// server that lost the results): the wheel while the change is loaded, then the new state with the
// reveal's line saying what changed and why (components/ui/ResultsReveal). A page nobody sees gets
// the change plainly, and the user is shown it when he sees the folder again (what he last saw is
// remembered per tab, libraryImportSeenResults). Start Matching works on the rows, so it is waited for
// first. What the user does himself (his own scans, their end or cancel, opening a folder) is never
// staged
export function installResultsStaging(
  core: ScanTaskCore,
  seen: { pageShown: Ref<boolean>; tabChanges: Ref<number> },
) {
  const { context, scanHistory } = core

  // What the view shows: the live state, but for a change waiting to be staged or being staged
  const shown = ref<ResultsAreaState | null>(null)
  // The folder whose rows were cleared because the server has no results for it
  const resultsGoneFolderId = ref<number | null>(null)
  // Results waiting for Start Matching or the load. Not saved: a reload shows the saved
  // results anyway
  const pending = ref<(StagedChange & { scanId: string | null }) | null>(null)
  // A change is being loaded: the wheel shows over the area meanwhile, with the line of the scan it
  // follows when the area was waiting for one
  const loading = ref(false)
  const loadingText = ref<string | null>(null)
  // What the reveal says, for the time it lasts (null: no reveal)
  const revealLine = ref<ResultsLine | null>(null)
  // How long its line stays readable before it fades
  const revealHoldMs = ref(revealTimings.holdMs)
  // Counts the changes played: the area is looked at again after each
  const flightsEnded = ref(0)

  const scansNow = () => sessionScansNewestFirst(core.scanTask.value, scanHistory.value)
  const _areaOf = (
    folderId: number,
    scans: LibraryImportScanTask[],
    ownScan: LibraryImportScanTask | null,
  ) =>
    resultsAreaOf({
      folderId,
      rowCount: context.hasRows.value ? 1 : 0,
      resultsLoaded: context.resultsLoaded.value,
      rowsScannedAt: context.lastScannedAt.value,
      goneFolderId: resultsGoneFolderId.value,
      ownScan,
      scans,
      pending: pending.value?.folderId === folderId ? pending.value : null,
    })

  const liveArea = computed<ResultsAreaState | null>(() => {
    const folderId = context.rootFolderId.value
    if (folderId === null) return null
    return _areaOf(folderId, scansNow(), core.scanTask.value)
  })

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

  // A scan another browser runs on the folder: the server replaced the folder's results when it
  // started, so what it says of them meanwhile is not news; the scan's end brings the new ones
  const _scannedElsewhere = (folderId: number) =>
    scanHistory.value.some(
      (scan) =>
        scan.startedElsewhere && scan.rootFolderId === folderId && isActiveScanStatus(scan.status),
    )

  // The folder's scan was replaced by one that has not ended (or is not known yet): the server dropped
  // the old results for it, the new scan brings what the area shows next
  const _replacedByScanUnderway = (folderId: number) =>
    scansNow().some((scan) => {
      if (scan.rootFolderId !== folderId || scan.status !== 'replaced' || !scan.replacedBy)
        return false
      const replacer = scansNow().find((other) => other.jobExternalId === scan.replacedBy)
      return !replacer || isActiveScanStatus(replacer.status)
    })

  function stageResultsChange(change: StagedChange) {
    if (
      context.rootFolderId.value !== change.folderId ||
      core.folderIsBeingScanned(change.folderId) ||
      _scannedElsewhere(change.folderId) ||
      (change.change === 'clear' && _replacedByScanUnderway(change.folderId))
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
  let revealTimer: ReturnType<typeof setTimeout> | null = null

  // The reveal: the line says what happened for the time the shared timings give, then goes (no
  // reveal when they are 0)
  function _endReveal() {
    if (revealTimer) clearTimeout(revealTimer)
    revealTimer = null
    revealLine.value = null
  }

  // comingBack: the user opens the page or sees it again, the line stays longer (returnHoldMs)
  function _startReveal(line: ResultsLine, comingBack = false) {
    _endReveal()
    if (revealMs() <= 0) return
    revealHoldMs.value = comingBack ? returnHoldMs : revealTimings.holdMs
    revealLine.value = line
    _armRevealTimer()
  }

  function _armRevealTimer() {
    revealTimer = setTimeout(_endReveal, revealHoldMs.value + revealTimings.fadeMs)
  }

  // The wheel over the results area: a change loading, the folder loading, a scan running
  function _wheelUp(): boolean {
    return loading.value || context.folderLoading.value || shown.value?.kind === 'scanning'
  }

  function _endFlight() {
    activeFlight = 0
    loading.value = false
    loadingText.value = null
  }

  // The user showed another folder: once its results are loaded, the reveal says what it holds, unless
  // a change staged for it says more (one reveal, not two). Not at the page's first folder
  let revealAfterLoad = false
  const _loadingLine = (folderId: number) => `Loading ${_folderName(folderId)}…`

  // The folder just loaded, its state shown as it is
  function _revealLoaded(folderId: number, area: ResultsAreaState) {
    if (!revealAfterLoad) return
    revealAfterLoad = false
    const line = folderLoadedReveal(area, _folderName(folderId), scansNow(), context.rowCount.value)
    if (line) _startReveal(line)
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

  // What the wheel says of the scan behind a scanning area
  function _scanningText(area: ResultsAreaState | null): string | null {
    if (area?.kind !== 'scanning') return null
    const scan = scansNow().find((candidate) => candidate.jobExternalId === area.scanId)
    return scanningLine(scan, _folderName(scan?.rootFolderId ?? context.rootFolderId.value ?? 0))
  }

  // plain: the change is made, nobody is shown it. staged: the wheel, the change, the reveal's line
  // when it changed the area. replay: the same for a change already made while nobody looked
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
        // What the area was waiting for is still what the wheel says it waits for
        loadingText.value =
          before?.kind === 'scanning'
            ? _scanningText(before)
            : revealAfterLoad
              ? _loadingLine(folderId)
              : null
        revealAfterLoad = false
        loading.value = true
        // Never played inside the check that starts it: the area is looked at again after
        await Promise.resolve()
        if (outdated()) return
      }
      // Results that came while the area was loaded are the ones to show: only the final state is staged
      const applied = pending.value ?? change
      if (applied) await _applyChange(applied)
      if (outdated()) return
      if (_covers(applied, pending.value)) pending.value = null
      const after = liveArea.value
      shown.value = after
      if (!after) return
      if (core.isSeen()) core.rememberArea(folderId, after)
      const line = resultsAreaReveal(
        after,
        _folderName(folderId),
        scansNow(),
        context.rowCount.value,
      )
      if (mode !== 'plain' && line && (mode === 'replay' || !sameResultsArea(before, after)))
        _startReveal(line, mode === 'replay')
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
      _endReveal()
      revealAfterLoad = shownFolderId !== null && folderId !== null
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
    // The user's showing of the folder is waited for: nothing of it is shown yet (the wheel is)
    if (context.folderLoading.value) return
    // The folder is still being loaded: nothing is known of what it shows
    if (context.loadedFolderId.value !== folderId || !core.isSeen()) {
      _showLive(live)
      if (context.loadedFolderId.value === folderId) revealAfterLoad = false
      return
    }
    if (!remembered) {
      // The first visit of the folder in this tab: nothing is news
      _showLive(live)
      core.rememberArea(folderId, live)
      _revealLoaded(folderId, live)
      return
    }
    if (sameResultsArea(remembered, live) || isWaitingElsewhere(live, scansNow())) {
      _showLive(live)
      _revealLoaded(folderId, live)
      return
    }
    if (isOwnResultsArea(live, scansNow())) {
      // The end of the user's own scan: said by the reveal like any other, with no toast
      const endOfScan = shown.value?.kind === 'scanning' && live.kind !== 'scanning'
      _showLive(live)
      core.rememberArea(folderId, live)
      const line = resultsAreaReveal(
        live,
        _folderName(folderId),
        scansNow(),
        context.rowCount.value,
      )
      if (endOfScan && line) _startReveal(line)
      else _revealLoaded(folderId, live)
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
      // A load that failed ends without a loaded folder: the area is looked at again all the same
      context.folderLoading,
      pending,
      loading,
      flightsEnded,
      seen.pageShown,
      seen.tabChanges,
    ],
    _reconcile,
    { flush: 'pre' },
  )

  // A line is read for its whole hold once the wheel over it is gone, however long the wheel stayed:
  // its time stops while a wheel of loading is up. A scan's wheel ends the line, as it always did
  watch(
    _wheelUp,
    (up) => {
      if (revealLine.value === null) return
      if (!up) {
        if (revealTimer === null) _armRevealTimer()
        return
      }
      if (shown.value?.kind === 'scanning') _endReveal()
      else if (revealTimer) {
        clearTimeout(revealTimer)
        revealTimer = null
      }
    },
    { flush: 'sync' },
  )

  core.noticeNewerResults = noticeNewerResults
  core.stageResultsChange = stageResultsChange
  onScopeDispose(() => {
    pending.value = null
    _endFlight()
    _endReveal()
  })

  // What was shown when the wheel appeared: kept as it was until the scan ends, whatever the scans
  // say meanwhile (the server replaces the folder's previous scan when a new one starts)
  let keptContent: ResultsAreaState | null = null
  watch(
    shown,
    (area) => {
      if (area && area.kind !== 'scanning') keptContent = area
      else if (!area) keptContent = null
      // A line of an earlier change must not come back once the wheel is gone
      if (area?.kind === 'scanning') _endReveal()
    },
    { flush: 'sync' },
  )

  // What is under the wheel while a scan runs: what was shown before it (its rows stay until the scan
  // ends), else, for a folder first seen while scanned, the area without the scan
  const resultsContent = computed<ResultsAreaState | null>(() => {
    const folderId = context.rootFolderId.value
    // The folder's results are on their way: an empty room, not a state that is not the folder's own
    if (context.folderLoading.value) return null
    if (shown.value?.kind !== 'scanning' || folderId === null) return shown.value
    if (keptContent) return keptContent
    const finished = scansNow().filter((scan) => !isActiveScanStatus(scan.status))
    return _areaOf(folderId, finished, null)
  })

  // What the view's ResultsReveal says: the wheel while a scan runs or a change is loaded, then the
  // line of the reveal
  const resultsReveal = computed(() => ({
    pending: _wheelUp(),
    pendingText: context.folderLoading.value
      ? _loadingLine(context.rootFolderId.value ?? 0)
      : loading.value
        ? loadingText.value
        : _scanningText(shown.value),
    revealing: revealLine.value !== null,
    holdMs: revealHoldMs.value,
    revealText: revealLine.value?.text ?? null,
    revealTone: revealLine.value?.tone ?? ('success' as const),
  }))

  return {
    resultsArea: shown,
    resultsContent,
    resultsReveal,
    resultsGoneFolderId,
    // A change is waiting or playing: the server is not asked meanwhile (it brings the same news)
    resultsBeingApplied: computed(() => loading.value || pending.value !== null),
  }
}
