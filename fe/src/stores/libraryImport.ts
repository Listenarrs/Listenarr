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
import { defineStore } from 'pinia'
import { ref, computed, onScopeDispose } from 'vue'
import { apiService } from '@/services/api'
import { getApiValidationError } from '@/services/apiErrors'
import { followUnmatchedScanJob } from '@/services/unmatchedScanJob'
import {
  HTTP_BAD_GATEWAY,
  HTTP_GATEWAY_TIMEOUT,
  HTTP_NOT_FOUND,
  HTTP_REQUEST_TIMEOUT,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
  NETWORK_ERROR_MESSAGE,
} from '@/services/httpStatus'
import { signalRService } from '@/services/signalr'
import { SCAN_CANCELED_ELSEWHERE, SCAN_CANCELED_HERE } from '@/utils/libraryImportScanFailure'
import {
  loadScanHistory,
  loadScanTask,
  onScanStateChanged,
  saveScanHistory,
  saveScanTask,
  withScanStateLock,
} from '@/utils/libraryImportScanStorage'
import { logger } from '@/utils/logger'
import { randomUuid } from '@/utils/uuid'
import { replacesEarlierScans, staleScanIds } from '@/utils/libraryImportScanStaleness'
import { buildLibraryImportSearchParams } from '@/utils/libraryImportSearch'
import {
  isEmptyRecord,
  recordOfResponse,
  searchCandidates,
  type SearchFields,
} from '@/services/audiobookSearch'
import {
  catalogueDurationSeconds,
  chooseCandidate,
  type MatchAssessment,
  type RankedCandidate,
} from '@/utils/matching/confidence'
import { libraryImportReference } from '@/utils/matching/references'
import { assessBookCandidate, rankBookCandidates } from '@/utils/matching/bookMatching'
import { prepareCandidates } from '@/services/matchingCandidates'
import { normalizeSearchRegion, regionLabel } from '@/utils/languageMapping'
import { useConfigurationStore } from '@/stores/configuration'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { buildSeriesFields } from '@/utils/seriesUtils'
import type { SeriesEntry } from '@/utils/seriesUtils'
import type {
  SearchResult,
  AudibleBookMetadata,
  UnmatchedFileItem,
  UnmatchedFilesResponse,
} from '@/types'

// A scan of one root folder, from its start to its end. Kept in this browser (every tab, across
// restarts), so the page shows it again after a reload, finished or not.
export interface LibraryImportScanTask {
  // The UUID the page makes for the job when the scan starts and knows it by for good (start,
  // status, results, cancel, its end event); the server's own id never leaves the server. Saved
  // before the start is sent, so a reload or a lost answer still finds the job. Also the scan's key
  // in the scan lists. A start that joined another browser's scan takes that scan's id.
  jobExternalId: string
  rootFolderId: number
  // The folder's name (or path) when the scan started, so it can be named on any page
  folderName: string | null
  // The folder's path when the scan started (a scan saved before paths were kept has none)
  folderPath?: string | null
  status: 'starting' | 'running' | 'done' | 'failed' | 'canceled'
  startedAt: string
  finishedAt: string | null
  error: string | null
  // Why it failed (see utils/libraryImportScanFailure); a scan saved before reasons were kept has none
  errorReason?: string | null
  itemCount: number | null
  // The server no longer has this scan's results (it restarted, the job expired, or a newer scan
  // completed on the folder): stale, never asked about again (a scan only replaced is marked stale)
  resultsGone?: boolean
  // When the server removes a finished scan's job (the time it gave)
  resultsExpireAt?: string | null
  // Canceled by this browser, the server not having confirmed the cancel yet: saved with the cancel
  // before its request goes out, and sent again until the server answers it (a closed tab leaves it
  // to the next page). The server keeps a cancel that arrives before its start and refuses that
  // start, so a confirmed cancel is final, whatever the order the two requests arrived in
  cancelUnconfirmed?: boolean
  // Stale for good: once replaced by a newer scan of its folder, it stays stale even when that scan
  // is erased (utils/libraryImportScanStaleness)
  stale?: boolean
  // Started by another browser: this page's start joined it (the server answered with its id).
  // Canceling it stops it for that browser too, so the page asks first
  joined?: boolean
  // Its start never reached the server (refused, or interrupted): the server never had it, so it
  // replaces nothing (utils/libraryImportScanStaleness)
  neverReachedServer?: boolean
}

// The failure reason of a scan its root folder could not be opened for (UnmatchedScanFailureReason)
const UNMATCHED_SCAN_FOLDER_INACCESSIBLE = 'folder-inaccessible'
// The server's refusal of a start whose scan was canceled before the start reached it
const UNMATCHED_SCAN_JOB_CANCELED = 'unmatched_scan_job_canceled'
// The stale scans the browser keeps, newest first (a scan replaced by a newer one of its folder, or
// whose results the server no longer has): the Jobs page lists them, under Stale. Older stale scans
// are erased. The latest scan of a folder counts only once stale itself (its results gone); the
// current scan, stale or not, is never erased.
const SCAN_JOB_STALE_HISTORY_KEPT = 50
// The scans the Library Import scan history shows
export const SCAN_HISTORY_SHOWN = 10
// A scan reloaded while starting, that the server never received, is sent again within this time
const START_RESEND_WINDOW_MS = 10 * 60_000
// The longest delay a browser timer holds (a longer one fires at once)
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1
// A starting scan the server could not be asked about (the network) is asked about again after this
const START_RETRY_MS = 5_000
// How long a cancel that got no answer waits before it is sent again: longer each time, reset by any
// answer (a server that keeps failing is not asked every few seconds for good)
const CANCEL_RETRY_DELAYS_MS = [5_000, 10_000, 30_000, 60_000]
// Why a scan could not start, when the server's answer gave no message of its own
const START_FAILED_MESSAGE =
  'The server could not start the scan. Try again, or check the server logs.'
// Why a followed scan failed when how it ended could not be read
const SCAN_END_UNREADABLE_MESSAGE =
  'The server sent an answer about this scan the page could not read.'

export interface ImportMatchAssessment extends MatchAssessment {
  scanTitle?: string
  scanAuthor?: string
  scanNarrator?: string
  scanNarrators?: string[]
  scanAsin?: string
}

export interface LibraryImportItem {
  id: string // = fullPath (unique key)
  fullPath: string // path to audio file
  sourceFiles: string[] // all source files represented by this row
  folderPath: string // bookFolder (parent directory)
  relativePath: string // relative to root folder
  folderName: string // search term: last non-empty path segment
  // Detected from file scan
  detectedTitle?: string
  detectedAuthor?: string
  detectedAsin?: string
  detectedSeries?: string
  detectedNarrator?: string
  detectedNarrators?: string[]
  detectedDurationSeconds?: number
  matchAssessment?: ImportMatchAssessment
  matchSuggestions?: RankedCandidate[]
  format: string
  fileCount: number
  // Match state
  selectedMatch: SearchResult | null
  hasSearched: boolean // true once auto-search was attempted
  isSearching: boolean // currently in-flight
  // Why the last import dropped the match (its Audible record could not be found)
  matchError?: string
  // Selection
  selected: boolean
}

function extractFolderName(relativePath: string): string {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean)
  // Prefer the last meaningful segment (author/title structure)
  return parts[parts.length - 1] ?? relativePath
}

// The Audible catalogue has no usable record for the match's ASIN in its region: the book must not
// be imported without it, the user picks the match (and its region) again
class MatchRecordNotFoundError extends Error {}

function normalizeGenres(genres: unknown): string[] | undefined {
  if (!Array.isArray(genres)) return genres as string[] | undefined
  return genres
    .map((g) => (typeof g === 'string' ? g : ((g as { name?: string })?.name ?? '')))
    .filter(Boolean)
}

function unmatchedToImportItem(item: UnmatchedFileItem): LibraryImportItem {
  return {
    id: item.fullPath,
    fullPath: item.fullPath,
    sourceFiles:
      item.sourceFiles && item.sourceFiles.length > 0 ? item.sourceFiles : [item.fullPath],
    folderPath: item.bookFolder,
    relativePath: item.relativePath,
    folderName: extractFolderName(item.relativePath),
    detectedTitle: item.title,
    detectedAuthor: item.author,
    detectedAsin: item.asin,
    detectedSeries: item.series,
    detectedNarrator: item.narrator,
    detectedNarrators: item.narrators,
    detectedDurationSeconds: item.durationSeconds ?? undefined,
    format: item.format,
    fileCount: item.fileCount,
    selectedMatch: null,
    hasSearched: false,
    isSearching: false,
    selected: false,
  }
}

function matchToMetadata(result: SearchResult): AudibleBookMetadata {
  const authors: string[] =
    result.authors && result.authors.length > 0
      ? result.authors.map((a) => a.name ?? '').filter(Boolean)
      : []

  // series may come back as AudibleSeries[] from the search endpoint. A book can belong to
  // more than one series (Audnexus seriesPrimary/seriesSecondary), so every entry becomes a
  // membership; the scalar fields stay populated from the primary for older consumers.
  const seriesRaw = result.series as unknown
  const seriesEntries = Array.isArray(seriesRaw) ? (seriesRaw as SeriesEntry[]) : []
  const seriesFields = buildSeriesFields(seriesEntries)
  const series = seriesFields.series ?? (typeof seriesRaw === 'string' ? seriesRaw : undefined)
  const seriesNumber = seriesFields.seriesNumber ?? result.seriesNumber
  const seriesAsin = seriesFields.seriesAsin ?? result.seriesAsin

  return {
    title: result.title ?? '',
    asin: result.asin ?? '',
    authors,
    subtitle: result.subtitle,
    series,
    seriesNumber,
    seriesAsin,
    ...(seriesFields.seriesMemberships
      ? { seriesMemberships: seriesFields.seriesMemberships }
      : {}),
    description: result.description,
    publisher: result.publisher,
    language: result.language,
    runtime: result.runtime ?? result.lengthMinutes,
    imageUrl: result.imageUrl,
    // SearchResult.genres comes as objects {asin, name, type} from Audible;
    // AudibleBookMetadata.genres expects string[] (genre names only)
    genres: normalizeGenres(result.genres),
    narrators: result.narrators?.map((n) => n.name ?? '').filter(Boolean),
    publishYear: result.releaseDate?.substring(0, 4) ?? result.publishDate?.substring(0, 4),
    metadataSource: result.metadataSource,
    region: result.region,
  }
}

type ImportSelectionState = Pick<
  LibraryImportItem,
  | 'selectedMatch'
  | 'hasSearched'
  | 'selected'
  | 'matchError'
  | 'matchAssessment'
  | 'matchSuggestions'
>

function manualMatchAssessment(
  item: LibraryImportItem,
  result: SearchResult,
): ImportMatchAssessment {
  const assessment = assessBookCandidate(libraryImportReference(item), result)
  return {
    decision: 'manual',
    confidence: assessment.confidence,
    localDurationSeconds: item.detectedDurationSeconds,
    catalogueDurationSeconds: assessment.catalogueDurationSeconds,
    durationDifferenceSeconds: assessment.durationDifferenceSeconds,
    reasons: assessment.reasons,
  }
}

function sameNarratorSnapshot(left: string[] = [], right: string[] = []): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index])
}

function restoreImportItem(
  scan: UnmatchedFileItem,
  existing?: ImportSelectionState,
): LibraryImportItem {
  const fresh = unmatchedToImportItem(scan)
  if (!existing) return fresh
  const assessment = existing.matchAssessment
  // Confidence belongs to the scanned input snapshot. Changed audio/tags must be ranked again;
  // an explicit manual choice and legacy saved matches retain their existing behavior.
  if (
    assessment &&
    assessment.decision !== 'manual' &&
    ((!fresh.detectedAsin && assessment.localDurationSeconds !== fresh.detectedDurationSeconds) ||
      assessment.scanTitle !== fresh.detectedTitle ||
      assessment.scanAuthor !== fresh.detectedAuthor ||
      assessment.scanNarrator !== fresh.detectedNarrator ||
      !sameNarratorSnapshot(assessment.scanNarrators, fresh.detectedNarrators) ||
      assessment.scanAsin !== fresh.detectedAsin)
  )
    return fresh
  return {
    ...fresh,
    selectedMatch: existing.selectedMatch,
    hasSearched: existing.hasSearched,
    selected: existing.selected,
    matchError: existing.matchError,
    matchAssessment:
      assessment?.decision === 'manual' && existing.selectedMatch
        ? manualMatchAssessment(fresh, existing.selectedMatch)
        : assessment,
    matchSuggestions: existing.matchSuggestions,
  }
}

export const useLibraryImportStore = defineStore('libraryImport', () => {
  const items = ref<Record<string, LibraryImportItem>>({})
  const lookupQueue = ref<string[]>([])
  const isProcessing = ref(false)
  // Find Match searches running in their modals: importing waits until none is left, so a row can't
  // be imported while its match is being chosen
  const findMatchSearchCount = ref(0)
  const findMatchSearching = computed(() => findMatchSearchCount.value > 0)
  function findMatchSearchStarted() {
    findMatchSearchCount.value += 1
  }
  function findMatchSearchEnded() {
    findMatchSearchCount.value = Math.max(0, findMatchSearchCount.value - 1)
  }
  // The root folder the page shows: its rows are the only ones in items
  const rootFolderId = ref<number | null>(null)
  // The folder shown has results: saved ones, or those of a scan that finished
  const resultsLoaded = ref(false)
  const scanWarnings = ref<string[]>([])
  const lastScannedAt = ref<string | null>(null)
  const action = ref<'none' | 'move' | 'hardlink/copy'>('none')
  // The "to" folder of Move and Hardlink / Copy; null until one is chosen
  const destinationFolderId = ref<number | null>(null)
  // The quality profile for new books; null until one is chosen
  const qualityProfileId = ref<number | null>(null)
  const monitor = ref<'none' | 'all'>('all')
  const metadataFetchCount = ref(0)
  const importErrors = ref<string[]>([])

  // ─── Computed ────────────────────────────────────────────────────────────────

  const itemList = computed(() => Object.values(items.value))
  const selectedCount = computed(() => itemList.value.filter((i) => i.selected).length)
  const hasUnprocessedItems = computed(() => itemList.value.some((i) => !i.hasSearched))
  const processedCount = computed(() => itemList.value.filter((i) => i.hasSearched).length)
  const matchedCount = computed(() => itemList.value.filter((i) => i.selectedMatch).length)

  // ─── Scan task ────────────────────────────────────────────────────────────

  // One scan runs at a time. It belongs to the folder it was started on, whatever folder the page
  // shows meanwhile: its results are written to that folder's rows only, and only while it is shown
  // (the server keeps them for when it is shown again)
  const scanTask = ref<LibraryImportScanTask | null>(null)
  // The scans that came before it, newest first (each one ended: one scan runs at a time)
  const scanHistory = ref<LibraryImportScanTask[]>([])
  const scanTaskActive = computed(
    () => scanTask.value?.status === 'starting' || scanTask.value?.status === 'running',
  )
  const scanStatus = computed<'idle' | 'scanning' | 'done'>(() => {
    if (scanTaskActive.value && scanTask.value?.rootFolderId === rootFolderId.value)
      return 'scanning'
    return resultsLoaded.value ? 'done' : 'idle'
  })

  // Only the latest load of the folder shown may write its rows, and only the latest scan its task
  let currentLoad = 0
  let currentScanSequence = 0
  let stopFollowingScan: (() => void) | null = null

  function _showFolder(folderId: number): number {
    // Start Matching works on the rows shown: another folder's rows replace them, so it stops
    if (folderId !== rootFolderId.value) {
      stopProcessing()
      items.value = {}
      lastScannedAt.value = null
      resultsLoaded.value = false
    }
    rootFolderId.value = folderId
    scanWarnings.value = []
    return ++currentLoad
  }

  async function initFromRootFolder(id: number) {
    const load = _showFolder(id)
    try {
      const saved = await apiService.getSavedUnmatchedFiles(id)
      if (load !== currentLoad) return
      lastScannedAt.value = saved.lastScannedAt ?? null
      scanWarnings.value = saved.warnings ?? []
      _populateFromItems(saved.items, _loadPersistedMatches(id))
      // A past scan that found nothing is a result too
      resultsLoaded.value = saved.items.length > 0 || !!saved.lastScannedAt
    } catch (e) {
      logger.debug('[libraryImport] Failed to load saved results:', e)
    }
  }

  // Scans a folder and shows it. One scan at a time: while a scan runs, of this folder or another,
  // whichever tab or browser started it, nothing starts (the page says a scan is already running).
  // Decided under the browser-wide lock, from the scans read fresh: two tabs clicking Scan at once
  // give one start
  async function triggerScan(id: number): Promise<boolean> {
    _listenToServer()
    const startingScan = await withScanStateLock(() => {
      _syncSharedState()
      if (scanTaskActive.value) {
        if (scanTask.value?.rootFolderId === id) _showFolder(id)
        return null
      }
      const scanSequence = ++currentScanSequence
      _showFolder(id)
      // The previous scan joins the history; saved with the new one current, below
      if (scanTask.value) scanHistory.value = [scanTask.value, ...scanHistory.value]
      // The job external id is made here and saved before the request: a reload while it is on its
      // way still finds the scan (the server never runs the same start twice)
      _setTask({
        jobExternalId: randomUuid(),
        rootFolderId: id,
        ..._folderLabels(id),
        status: 'starting',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        errorReason: null,
        itemCount: null,
      })
      // Saved with it current. The previous scans of this folder go stale only once the server has
      // it (replacesEarlierScans)
      _saveHistory(scanHistory.value)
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
        _syncSharedState()
        const refusal = _noAnswer(startError) ? null : _startRefusal(startError)
        // Refused because its scan was canceled first: the server has that cancel, it is final
        if (refusal?.code === UNMATCHED_SCAN_JOB_CANCELED) {
          _patchScan(startingScanTask.jobExternalId, { cancelUnconfirmed: false })
          if (scanSequence === currentScanSequence)
            _endTask('canceled', null, SCAN_CANCELED_HERE, { cancelUnconfirmed: false })
          return
        }
        // Canceled meanwhile: its cancel says how it ends, whatever this answer
        if (scanSequence !== currentScanSequence) return
        if (!refusal) {
          // The request may still have reached the server: it stays starting, asked about soon
          _retryStartLater(startingScanTask)
        } else {
          _endTask('failed', refusal.error, refusal.reason, { neverReachedServer: true })
        }
      })
      return
    } finally {
      startsInFlight.delete(startingScanTask.jobExternalId)
    }
    if (disposed) return
    const joined = runsAs !== startingScanTask.jobExternalId
    await withScanStateLock(() => {
      _syncSharedState()
      if (disposed) return
      // Canceled while the start was on its way: its cancel, confirmed or still sent until it is,
      // stops the job this start made (a start that joined another browser's scan made none, and
      // that scan runs on)
      if (scanSequence !== currentScanSequence) return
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
        _setTask({ ...startedScanTask, jobExternalId: runsAs, status: 'running', joined: true })
      } else {
        _setTask({ ...startedScanTask, status: 'running' })
      }
      _followScan(scanSequence, runsAs)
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
    const scanSequence = currentScanSequence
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
        _syncSharedState()
        const resumedScanTask = scanTask.value
        if (
          disposed ||
          scanSequence !== currentScanSequence ||
          resumedScanTask?.jobExternalId !== startingScanTask.jobExternalId ||
          resumedScanTask.status !== 'starting'
        )
          return false
        if (received) {
          _setTask({ ...resumedScanTask, status: 'running' })
          _followScan(scanSequence, startingScanTask.jobExternalId)
          return false
        }
        if (Date.now() - Date.parse(startingScanTask.startedAt) > START_RESEND_WINDOW_MS) {
          _endTask('failed', null, 'start-interrupted', { neverReachedServer: true })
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

  // No answer from the server itself: none at all (the network), or one lost on the way (a proxy's
  // 502 or 504, a timeout): the start may have reached it. A 503 or 429 says it was not processed,
  // and other statuses are the server's own refusal.
  function _noAnswer(requestError: unknown): boolean {
    const httpStatus = (requestError as { status?: unknown })?.status
    return (
      typeof httpStatus !== 'number' ||
      httpStatus === HTTP_BAD_GATEWAY ||
      httpStatus === HTTP_GATEWAY_TIMEOUT ||
      httpStatus === HTTP_REQUEST_TIMEOUT
    )
  }

  // A cancel worth sending again soon: no answer (the network, a proxy's 502 or 504, a timeout), or
  // the server busy (503, 429). A refusal (signed out, forbidden, a server error) would only be
  // refused again: it waits for the next check. An error of the page's own is no reason at all
  function _cancelNotAnswered(cancelError: unknown): boolean {
    const failure = cancelError as { status?: unknown; message?: unknown } | undefined
    if (typeof failure?.status !== 'number') return failure?.message === NETWORK_ERROR_MESSAGE
    return [
      HTTP_REQUEST_TIMEOUT,
      HTTP_TOO_MANY_REQUESTS,
      HTTP_BAD_GATEWAY,
      HTTP_SERVICE_UNAVAILABLE,
      HTTP_GATEWAY_TIMEOUT,
    ].includes(failure.status)
  }

  // A starting scan the server could not be asked about: asked again in a few seconds, until the
  // server answers (followed, sent again within the window, or interrupted after it)
  let startRetryTimer: ReturnType<typeof setTimeout> | null = null
  function _retryStartLater(startingScanTask: LibraryImportScanTask) {
    if (startRetryTimer) clearTimeout(startRetryTimer)
    startRetryTimer = null
    if (disposed) return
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

  // Why the server would not start a scan: an unavailable root folder is one the page can explain;
  // otherwise the server's own message, not the raw response
  function _startRefusal(startError: unknown): { error: string; reason: string; code?: string } {
    const failure = startError as { body?: string } | undefined
    let body: { message?: string; code?: string } = {}
    try {
      body = JSON.parse(failure?.body ?? '{}') ?? {}
    } catch {
      body = {}
    }
    const error = body.message || START_FAILED_MESSAGE
    if (body.code === 'root_folder_scan_unavailable')
      return { error, reason: UNMATCHED_SCAN_FOLDER_INACCESSIBLE, code: body.code }
    return { error, reason: 'start-failed', code: body.code }
  }

  // Stops the running scan on the server and on the page (every tab: it is theirs too). The server
  // may have ended it a moment before: then the scan ends as the server says, with its results or
  // its failure. Given a scan (a question asked about it, a Jobs row), only that scan: another one
  // current by then is left running.
  async function cancelScan(jobExternalId?: string) {
    const canceledScan = await withScanStateLock(() => {
      _syncSharedState()
      if (jobExternalId !== undefined && scanTask.value?.jobExternalId !== jobExternalId)
        return null
      return _cancelHere()
    })
    if (canceledScan) await _sendCancel(canceledScan)
  }

  // The page's part of a cancel, under the lock: the scan ends canceled at once, by this browser.
  // The folder then says so, like a failure, rather than showing its previous results. Gives the
  // job external id to send the cancel for
  function _cancelHere(): string | null {
    const canceledScanTask = scanTask.value
    if (!canceledScanTask || !scanTaskActive.value) return null
    // What this tab still has on its way for it (its start, a check) is ignored from now on
    ++currentScanSequence
    stopFollowingScan?.()
    stopFollowingScan = null
    // Saved unconfirmed before the request goes out. Until the server confirms it, it replaces
    // nothing (its start may never have reached the server)
    _setTask({
      ...canceledScanTask,
      status: 'canceled',
      error: null,
      errorReason: SCAN_CANCELED_HERE,
      finishedAt: new Date().toISOString(),
      cancelUnconfirmed: true,
    })
    return canceledScanTask.jobExternalId
  }

  // The cancels this tab has on their way: not sent again meanwhile
  const cancelsInFlight = new Set<string>()

  // Asks the server to cancel the job, until it accepts: its answer confirms the cancel (the server
  // canceled the job, or keeps the cancel and will refuse its start). It may have ended just before:
  // the scan then ends as the server says, with its results or its failure. No answer, or the server
  // busy: sent again, less and less often; refused (signed out, forbidden, a server error): kept
  // unconfirmed and sent at the next check (a page opened, a reconnection, the sign-in)
  async function _sendCancel(jobExternalId: string) {
    if (cancelsInFlight.has(jobExternalId)) return
    cancelsInFlight.add(jobExternalId)
    let status: string
    try {
      ;({ status } = await apiService.cancelUnmatchedScan(jobExternalId))
    } catch (cancelError) {
      logger.debug('[libraryImport] Failed to cancel the scan:', cancelError)
      if (_cancelNotAnswered(cancelError)) _retryCancelsLater()
      else cancelRetryCount = 0
      return
    } finally {
      cancelsInFlight.delete(jobExternalId)
    }
    cancelRetryCount = 0
    await _updateScan(jobExternalId, { cancelUnconfirmed: false })
    if (status !== 'Completed' && status !== 'Failed') return
    try {
      const unmatchedResults = await apiService.getUnmatchedResults(jobExternalId)
      await withScanStateLock(() => {
        _syncSharedState()
        // Another scan started meanwhile, or this one was erased: it stays as the page left it
        const canceledScanTask = scanTask.value
        if (canceledScanTask?.jobExternalId !== jobExternalId) return
        if (canceledScanTask.status !== 'canceled') return
        if (unmatchedResults.status !== 'Completed')
          _endTask(
            'failed',
            unmatchedResults.error ?? 'Scan failed',
            unmatchedResults.errorReason ?? 'scan-failed',
          )
        else {
          try {
            _applyScanResults(unmatchedResults)
          } catch (applyError) {
            // As for a followed scan: it ends failed, rather than canceled with results it has
            logger.debug('[libraryImport] Failed to apply the canceled scan results:', applyError)
            _endTask('failed', SCAN_END_UNREADABLE_MESSAGE, 'scan-failed')
          }
        }
      })
    } catch (resultsError) {
      logger.debug('[libraryImport] Failed to read how the canceled scan ended:', resultsError)
    }
  }

  // Erases one scan (the current one once it ended, or an earlier one): from the job log and the
  // scan history alike, one list for both
  function dismissScan(jobExternalId: string) {
    deleteScans([jobExternalId])
  }

  // Erases these scans, from the job log and the scan history alike. A running one stays, and so does
  // one whose cancel the server has not confirmed: erased, it would never be sent again
  function deleteScans(jobExternalIds: string[]) {
    return withScanStateLock(() => {
      _syncSharedState()
      _eraseScans(jobExternalIds)
    })
  }

  function _eraseScans(jobExternalIds: string[]) {
    const toErase = new Set(
      jobExternalIds.filter((jobExternalId) => !_scanOf(jobExternalId)?.cancelUnconfirmed),
    )
    const currentScanTask = scanTask.value
    const currentErased =
      !!currentScanTask && !scanTaskActive.value && toErase.has(currentScanTask.jobExternalId)
    const historyErased = scanHistory.value.some((historyScanTask) =>
      toErase.has(historyScanTask.jobExternalId),
    )
    if (currentErased) _clearTask()
    if (historyErased)
      _saveHistory(
        scanHistory.value.filter((historyScanTask) => !toErase.has(historyScanTask.jobExternalId)),
      )
  }

  // The latest scan of a folder kept in this browser (running, or how it ended), whatever folder is
  // shown
  function latestScanOf(folderId: number): LibraryImportScanTask | null {
    const tasks = [...(scanTask.value ? [scanTask.value] : []), ...scanHistory.value]
    const latest = tasks.find((candidateScanTask) => candidateScanTask.rootFolderId === folderId)
    // A scan once replaced stays stale: not its folder's scan any more, even with its newer one erased
    return latest && !latest.stale ? latest : null
  }

  // Saved trimmed: the stale scans beyond SCAN_JOB_STALE_HISTORY_KEPT are erased, the current scan
  // counted when it is stale (but never erased)
  function _saveHistory(
    historyToSave: LibraryImportScanTask[],
    currentScanTask: LibraryImportScanTask | null = scanTask.value,
  ) {
    // A scan the server may not have yet replaces nothing (replacesEarlierScans)
    const staleIds = staleScanIds([...(currentScanTask ? [currentScanTask] : []), ...historyToSave])
    let staleKept = currentScanTask && staleIds.has(currentScanTask.jobExternalId) ? 1 : 0
    const history = historyToSave.filter((historyScanTask) => {
      if (!staleIds.has(historyScanTask.jobExternalId)) return true
      if (staleKept < SCAN_JOB_STALE_HISTORY_KEPT) {
        staleKept += 1
        return true
      }
      // Kept beyond the cap until its cancel is confirmed: erased, it would never be sent again
      return !!historyScanTask.cancelUnconfirmed
    })
    // Stale is final: marked, so it stays stale whatever happens to the scan that replaced it
    const markedHistory = history.map((historyScanTask) =>
      staleIds.has(historyScanTask.jobExternalId) && !historyScanTask.stale
        ? { ...historyScanTask, stale: true }
        : historyScanTask,
    )
    scanHistory.value = markedHistory
    saveScanHistory(markedHistory)
    _armExpiryTimer()
  }

  // The scans as every tab of the browser has them now: another tab may have started, ended,
  // canceled or erased one. This tab follows the current scan, whichever tab started it, and stops
  // following one another tab ended
  function _syncSharedState() {
    const savedScanTask = loadScanTask()
    // One entry per scan: the current one is never also in the history
    scanHistory.value = loadScanHistory().filter(
      (historyScanTask) => historyScanTask.jobExternalId !== savedScanTask?.jobExternalId,
    )
    const shownScanTask = scanTask.value
    if (savedScanTask?.jobExternalId !== shownScanTask?.jobExternalId) {
      // Another scan is the current one now (or none): what this tab still has on its way for the
      // previous one is ignored
      stopFollowingScan?.()
      stopFollowingScan = null
      const scanSequence = ++currentScanSequence
      scanTask.value = savedScanTask
      // A scan of the folder shown already done (this tab missed the steps in between): its
      // results loaded
      if (
        shownScanTask &&
        savedScanTask?.status === 'done' &&
        rootFolderId.value === savedScanTask.rootFolderId
      )
        void initFromRootFolder(savedScanTask.rootFolderId)
      if (savedScanTask?.status === 'running')
        _followScan(scanSequence, savedScanTask.jobExternalId)
      // Its start on its way from another tab, which may close before the answer: picked up here
      // if it is still starting in a few seconds
      else if (savedScanTask?.status === 'starting') _retryStartLater(savedScanTask)
    } else if (savedScanTask && shownScanTask) {
      scanTask.value = savedScanTask
      const wasActive = shownScanTask.status === 'starting' || shownScanTask.status === 'running'
      // Its start answered in another tab: followed here too
      if (savedScanTask.status === 'running' && !stopFollowingScan)
        _followScan(currentScanSequence, savedScanTask.jobExternalId)
      if (wasActive && !scanTaskActive.value) {
        // Ended in another tab: as it ended there. What this tab still has on its way for it (its
        // start, a check) is ignored
        ++currentScanSequence
        stopFollowingScan?.()
        stopFollowingScan = null
      }
      // Done in another tab (it ended there, or its cancel came too late): its results loaded when
      // its folder is shown
      if (
        savedScanTask.status === 'done' &&
        shownScanTask.status !== 'done' &&
        rootFolderId.value === savedScanTask.rootFolderId
      )
        void initFromRootFolder(savedScanTask.rootFolderId)
    }
    _armExpiryTimer()
  }

  // The cancels the server has not confirmed yet are sent now (another tab's included: it may have
  // closed meanwhile)
  function _sendUnconfirmedCancels() {
    for (const keptScanTask of [scanTask.value, ...scanHistory.value])
      if (keptScanTask?.cancelUnconfirmed) void _sendCancel(keptScanTask.jobExternalId)
  }

  // The cancels without an answer are sent again later (one timer for them all), waiting longer
  // after each failure. A hidden tab sends nothing: shown again, it sends what is left
  let cancelRetryTimer: ReturnType<typeof setTimeout> | null = null
  let cancelRetryCount = 0
  function _retryCancelsLater() {
    if (cancelRetryTimer || disposed) return
    const retryDelay =
      CANCEL_RETRY_DELAYS_MS[Math.min(cancelRetryCount, CANCEL_RETRY_DELAYS_MS.length - 1)]
    cancelRetryCount += 1
    cancelRetryTimer = setTimeout(() => {
      cancelRetryTimer = null
      if (typeof document !== 'undefined' && document.hidden) return
      void withScanStateLock(() => {
        _syncSharedState()
        _sendUnconfirmedCancels()
      })
    }, retryDelay)
  }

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
      _syncSharedState()
      // Trimmed once both are known: the current scan makes older ones of its folder stale
      _saveHistory(scanHistory.value)
      _sendUnconfirmedCancels()
      _listenToServer()
      _resumeStartingScan()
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

  function _resumeStartingScan() {
    const currentScanTask = scanTask.value
    if (
      currentScanTask?.status === 'starting' &&
      !startsInFlight.has(currentScanTask.jobExternalId)
    )
      void _resumeStart(currentScanTask)
  }

  // Set up once for the app: a SignalR reconnection (the server may have restarted), a scan this
  // browser doesn't know ending (another browser's), and the tab shown again (its timers were held
  // back)
  let listening = false
  let connectionLost = false
  const stopListening: Array<() => void> = []
  function _listenToServer() {
    if (listening) return
    listening = true
    const disconnected = signalRService.onDisconnected(() => {
      connectionLost = true
    })
    const connected = signalRService.onConnected(() => {
      // The first connection is no news; one after a loss may follow a restart
      if (!connectionLost) return
      connectionLost = false
      _resumeStartingScan()
      _askAboutWatchedScans()
      void withScanStateLock(() => {
        _syncSharedState()
        _sendUnconfirmedCancels()
      })
    })
    const scanEnded = signalRService.onUnmatchedScanComplete(({ jobExternalId }) => {
      const isSessionJob = [scanTask.value, ...scanHistory.value].some(
        (keptScanTask) => !!keptScanTask && keptScanTask.jobExternalId === jobExternalId,
      )
      if (!isSessionJob) _askAboutWatchedScans()
    })
    // Another tab changed the scans: this one follows
    const otherTabChanged = onScanStateChanged(() => _syncSharedState())
    stopListening.push(disconnected, connected, scanEnded, otherTabChanged)
    if (typeof document !== 'undefined') {
      // Its memory may be old (storage events can be missed while hidden), and the cancels it held
      // back while hidden go now
      const shown = () => {
        if (document.hidden) return
        void withScanStateLock(() => {
          _syncSharedState()
          _expireDueScans()
          _sendUnconfirmedCancels()
        })
      }
      document.addEventListener('visibilitychange', shown)
      stopListening.push(() => document.removeEventListener('visibilitychange', shown))
    }
  }

  // The store disposed (tests, hot reload): nothing it set up keeps running, and what it still has on
  // its way (a start, a check) arms nothing more
  let disposed = false
  onScopeDispose(() => {
    disposed = true
    for (const stop of stopListening.splice(0)) stop()
    listening = false
    stopFollowingScan?.()
    stopFollowingScan = null
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = null
    if (startRetryTimer) clearTimeout(startRetryTimer)
    startRetryTimer = null
    if (cancelRetryTimer) clearTimeout(cancelRetryTimer)
    cancelRetryTimer = null
  })

  const checkingResults = new Set<string>()

  async function _checkResultsOf(jobExternalId: string) {
    if (checkingResults.has(jobExternalId)) return
    checkingResults.add(jobExternalId)
    try {
      const { expiresAt } = await apiService.getUnmatchedScanStatus(jobExternalId)
      if (expiresAt) await _updateScan(jobExternalId, { resultsExpireAt: expiresAt })
    } catch (statusError) {
      if ((statusError as { status?: number })?.status === HTTP_NOT_FOUND)
        await _updateScan(jobExternalId, { resultsGone: true })
    } finally {
      checkingResults.delete(jobExternalId)
    }
  }

  // Under the lock, on the scans read fresh
  function _expireDueScans() {
    const now = Date.now()
    for (const watchedScanTask of _watchedScans())
      if (watchedScanTask.resultsExpireAt && Date.parse(watchedScanTask.resultsExpireAt) <= now)
        _patchScan(watchedScanTask.jobExternalId, { resultsGone: true })
  }

  function _expireDueScansShared() {
    return withScanStateLock(() => {
      _syncSharedState()
      _expireDueScans()
    })
  }

  // One timer, for the next expiry among the watched scans; set again whenever the scans change
  let expiryTimer: ReturnType<typeof setTimeout> | null = null
  function _armExpiryTimer() {
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = null
    if (disposed) return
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

  // A change of a kept scan from an answer of the server: under the lock, on the scans read fresh,
  // and only to a scan still kept (another tab may have replaced or erased it meanwhile)
  function _updateScan(jobExternalId: string, patch: Partial<LibraryImportScanTask>) {
    return withScanStateLock(() => {
      _syncSharedState()
      _patchScan(jobExternalId, patch)
    })
  }

  // Under the lock, on the scans read fresh
  function _patchScan(jobExternalId: string, patch: Partial<LibraryImportScanTask>) {
    if (scanTask.value?.jobExternalId === jobExternalId) {
      _setTask({ ...scanTask.value, ...patch })
      return
    }
    if (
      scanHistory.value.some((historyScanTask) => historyScanTask.jobExternalId === jobExternalId)
    )
      _saveHistory(
        scanHistory.value.map((historyScanTask) =>
          historyScanTask.jobExternalId === jobExternalId
            ? { ...historyScanTask, ...patch }
            : historyScanTask,
        ),
      )
  }

  // One follower at a time: a scan followed again (its start answered here and in another tab) stops
  // the previous one
  function _followScan(scanSequence: number, jobExternalId: string) {
    if (disposed) return
    stopFollowingScan?.()
    stopFollowingScan = followUnmatchedScanJob(jobExternalId, (scanOutcome) => {
      if (scanSequence !== currentScanSequence) return
      // Applied under the lock, from the scans read fresh: another tab may have ended it first (a
      // cancel there is this browser's), and its ending stands. The follower stays set until then,
      // so a change heard meanwhile doesn't start a second one
      void withScanStateLock(() => {
        _syncSharedState()
        if (scanSequence !== currentScanSequence) return
        if (scanTask.value?.jobExternalId !== jobExternalId || !scanTaskActive.value) return
        stopFollowingScan = null
        if (scanOutcome.kind === 'completed') _applyScanResults(scanOutcome.response)
        else if (scanOutcome.kind === 'failed')
          _endTask('failed', scanOutcome.error, scanOutcome.reason)
        // Canceled, and not by this browser (its own cancel stops following first)
        else _endTask('canceled', null, SCAN_CANCELED_ELSEWHERE)
      }).catch((followError) => {
        // An answer the page can't read: the scan ends failed, rather than running for good
        logger.debug('[libraryImport] Failed to apply how the scan ended:', followError)
        void withScanStateLock(() => {
          _syncSharedState()
          if (scanTask.value?.jobExternalId !== jobExternalId || !scanTaskActive.value) return
          _endTask('failed', SCAN_END_UNREADABLE_MESSAGE, 'scan-failed')
        })
      })
    })
  }

  // The rows first: an answer they can't be built from throws before the scan is saved done (it
  // ends failed instead, never done without rows)
  function _applyScanResults(unmatchedResults: UnmatchedFilesResponse) {
    const finishedScanTask = scanTask.value!
    const finishedAt = unmatchedResults.completedAt ?? new Date().toISOString()
    const itemCount = unmatchedResults.items.length
    if (rootFolderId.value === finishedScanTask.rootFolderId) {
      _populateFromItems(
        unmatchedResults.items,
        _loadPersistedMatches(finishedScanTask.rootFolderId),
      )
      // A load of this folder still pending would bring back older results
      ++currentLoad
      scanWarnings.value = unmatchedResults.warnings ?? []
      _persistMatches()
      lastScannedAt.value = finishedAt
      resultsLoaded.value = true
    }
    _setTask({
      ...finishedScanTask,
      status: 'done',
      // A cancel that came too late: done, not canceled
      error: null,
      errorReason: null,
      finishedAt,
      itemCount,
      resultsExpireAt: unmatchedResults.expiresAt ?? null,
    })
  }

  function _endTask(
    status: 'failed' | 'canceled',
    error: string | null = null,
    errorReason: string | null = null,
    endDetails: Pick<LibraryImportScanTask, 'neverReachedServer' | 'cancelUnconfirmed'> = {},
  ) {
    if (!scanTask.value) return
    _setTask({
      ...scanTask.value,
      ...endDetails,
      status,
      error,
      errorReason,
      finishedAt: new Date().toISOString(),
    })
  }

  // How a scan names its folder (kept: the folder may be renamed or removed later)
  function _folderLabels(
    folderId: number,
  ): Pick<LibraryImportScanTask, 'folderName' | 'folderPath'> {
    const folder = useRootFoldersStore().folders.find((rootFolder) => rootFolder.id === folderId)
    return {
      folderName: folder ? folder.name || folder.path : null,
      folderPath: folder ? folder.path : null,
    }
  }

  // A scan kept in this browser, current or earlier, by its external id
  function _scanOf(jobExternalId: string): LibraryImportScanTask | undefined {
    return [...(scanTask.value ? [scanTask.value] : []), ...scanHistory.value].find(
      (keptScanTask) => keptScanTask.jobExternalId === jobExternalId,
    )
  }

  // The current scan erased: none until the next one
  function _clearTask() {
    scanTask.value = null
    saveScanTask(null)
    _armExpiryTimer()
  }

  function _setTask(scanTaskToSave: LibraryImportScanTask) {
    // The server has it now (its start answered, or joined; its cancel answered): it replaces the
    // earlier scans of its folder from now on
    const startAnswered =
      !!scanTask.value &&
      !replacesEarlierScans(scanTask.value) &&
      replacesEarlierScans(scanTaskToSave)
    scanTask.value = scanTaskToSave
    saveScanTask(scanTaskToSave)
    if (startAnswered) _saveHistory(scanHistory.value)
    _armExpiryTimer()
  }

  // The rows of these results, keeping the matches already made (in the rows shown, or saved)
  function _populateFromItems(
    scanItems: UnmatchedFileItem[],
    persisted: Record<string, PersistedEntry> = {},
  ) {
    const newItems: Record<string, LibraryImportItem> = {}
    for (const item of scanItems) {
      const existing = items.value[item.fullPath] ?? persisted[item.fullPath]
      newItems[item.fullPath] = restoreImportItem(item, existing)
    }
    items.value = newItems
  }

  // ─── localStorage persistence ──────────────────────────────────────────────

  type PersistedEntry = {
    selectedMatch: SearchResult | null
    hasSearched: boolean
    selected: boolean
    matchError?: string
    matchAssessment?: ImportMatchAssessment
  }

  function _storageKey(folderId: number): string {
    return `listenarr-import-matches-${folderId}`
  }

  function _persistMatches(): void {
    if (!rootFolderId.value) return
    const state: Record<string, PersistedEntry> = {}
    for (const [path, item] of Object.entries(items.value)) {
      state[path] = {
        selectedMatch: item.selectedMatch,
        hasSearched: item.hasSearched,
        selected: item.selected,
        matchError: item.matchError,
        matchAssessment: item.matchAssessment,
      }
    }
    try {
      localStorage.setItem(_storageKey(rootFolderId.value), JSON.stringify(state))
    } catch {
      /* non-fatal */
    }
  }

  function _loadPersistedMatches(folderId: number): Record<string, PersistedEntry> {
    try {
      const raw = localStorage.getItem(_storageKey(folderId))
      if (!raw) return {}
      return JSON.parse(raw) as Record<string, PersistedEntry>
    } catch {
      return {}
    }
  }

  // ─── Region-aware search ──────────────────────────────────────────────────

  async function _configuredRegion(): Promise<string> {
    const configStore = useConfigurationStore()
    if (!configStore.applicationSettings) await configStore.loadApplicationSettings()
    return normalizeSearchRegion(configStore.applicationSettings?.defaultSearchRegion)
  }

  // Search one Audible region: the one given (picked by the user) or the configured one. There is no
  // automatic switch to another catalogue. Results are tagged with their region, so the import
  // fetches their full metadata (authors, narrators) from the same catalogue and keeps that region.
  async function searchInRegion(
    params: SearchFields & { cap: number },
    region?: string,
  ): Promise<SearchResult[]> {
    return searchCandidates(params, region || (await _configuredRegion()))
  }

  // ─── Queue Processing ─────────────────────────────────────────────────────

  // Only the latest Start Matching run may go on: a stopped one ends after its search in flight
  let currentMatchingRun = 0
  const matchingRows = new Map<string, number>()

  function startProcessing() {
    const unsearched = itemList.value.filter((i) => !i.hasSearched).map((i) => i.id)
    if (unsearched.length === 0) return
    lookupQueue.value = unsearched
    isProcessing.value = true
    metadataFetchCount.value = 0
    processNext()
  }

  function stopProcessing() {
    currentMatchingRun++
    lookupQueue.value = []
    isProcessing.value = false
    // Clear any in-flight isSearching flags
    for (const id of Object.keys(items.value)) {
      const entry = items.value[id]
      if (entry?.isSearching) {
        items.value = { ...items.value, [id]: { ...entry, isSearching: false } }
      }
    }
  }

  async function processNext() {
    const run = ++currentMatchingRun
    while (run === currentMatchingRun && isProcessing.value && lookupQueue.value.length > 0) {
      const id: string = lookupQueue.value[0]!
      lookupQueue.value = lookupQueue.value.slice(1)

      const item = items.value[id]
      if (!item || item.hasSearched) continue
      const folderId = rootFolderId.value
      matchingRows.set(id, run)

      items.value = { ...items.value, [id]: { ...item, isSearching: true } }

      try {
        const searchParams = buildLibraryImportSearchParams(item, 5)
        const byAsin = !!searchParams.asin
        const results = await searchInRegion(searchParams)
        metadataFetchCount.value++
        // ASIN results are authoritative — take the first result directly without author comparison
        const outcome = byAsin
          ? {
              match: results[0] ?? null,
              assessment: {
                decision: results.length ? 'automatic' : 'no-match',
                confidence: results.length ? 1 : 0,
                localDurationSeconds: item.detectedDurationSeconds,
                catalogueDurationSeconds: results[0]
                  ? catalogueDurationSeconds(results[0])
                  : undefined,
                reasons: ['Direct ASIN lookup'],
              } as ImportMatchAssessment,
              suggestions: [] as RankedCandidate[],
            }
          : await verifiedAutomaticMatch(
              results,
              searchParams.title ?? '',
              item,
              () => run === currentMatchingRun && isProcessing.value,
            )
        const assessment: ImportMatchAssessment = outcome.assessment
        assessment.scanTitle = item.detectedTitle
        assessment.scanAuthor = item.detectedAuthor
        assessment.scanNarrator = item.detectedNarrator
        assessment.scanNarrators = item.detectedNarrators
        assessment.scanAsin = item.detectedAsin
        // The row may have left the page meanwhile (another folder loaded or scanned)
        const current = items.value[id]
        if (!current || matchingRows.get(id) !== run || rootFolderId.value !== folderId) continue
        matchingRows.delete(id)
        if (
          current.detectedTitle !== item.detectedTitle ||
          current.detectedAuthor !== item.detectedAuthor ||
          current.detectedAsin !== item.detectedAsin ||
          current.detectedNarrator !== item.detectedNarrator ||
          !sameNarratorSnapshot(current.detectedNarrators, item.detectedNarrators) ||
          current.detectedDurationSeconds !== item.detectedDurationSeconds
        ) {
          items.value = {
            ...items.value,
            [id]: { ...current, isSearching: false, hasSearched: false },
          }
          continue
        }
        items.value = {
          ...items.value,
          [id]: {
            ...current,
            isSearching: false,
            hasSearched: true,
            selectedMatch: outcome.match,
            selected: outcome.match !== null,
            matchAssessment: assessment,
            matchSuggestions: outcome.suggestions,
          },
        }
        _persistMatches()
      } catch {
        const current = items.value[id]
        if (current && matchingRows.get(id) === run && rootFolderId.value === folderId)
          items.value = {
            ...items.value,
            [id]: { ...current, isSearching: false, hasSearched: true },
          }
      } finally {
        if (matchingRows.get(id) === run) matchingRows.delete(id)
      }
    }
    if (run === currentMatchingRun) isProcessing.value = false
  }

  async function verifiedAutomaticMatch(
    results: SearchResult[],
    title: string,
    item: LibraryImportItem,
    isCurrentRun: () => boolean,
  ) {
    const reference = libraryImportReference(item, title)
    const prepared = await prepareCandidates(results, reference, {
      region: await _configuredRegion(),
      isActive: isCurrentRun,
    })
    const suggestions = rankBookCandidates(prepared.results, reference)
    const outcome = chooseCandidate(suggestions, reference.durationSeconds)
    if (prepared.incomplete) {
      outcome.match = null
      outcome.assessment.decision = 'low-confidence'
      outcome.assessment.reasons.push('Matching stopped before all editions could be verified')
    }
    return { ...outcome, suggestions }
  }

  // ─── Match management ─────────────────────────────────────────────────────

  function selectMatch(id: string, match: SearchResult) {
    const item = items.value[id]
    if (!item) return
    matchingRows.delete(id)
    items.value[id] = {
      ...item,
      selectedMatch: match,
      hasSearched: true,
      selected: true,
      matchError: undefined,
      isSearching: false,
      matchAssessment: manualMatchAssessment(item, match),
    }
    _persistMatches()
  }

  function clearMatch(id: string) {
    const item = items.value[id]
    if (!item) return
    items.value[id] = { ...item, selectedMatch: null, selected: false, matchAssessment: undefined }
    _persistMatches()
  }

  // ─── Selection ────────────────────────────────────────────────────────────

  function toggleSelect(id: string) {
    const item = items.value[id]
    if (!item) return
    items.value[id] = { ...item, selected: !item.selected }
    _persistMatches()
  }

  function toggleSelectAll() {
    const allSelected = itemList.value.filter((i) => i.selectedMatch).every((i) => i.selected)
    for (const item of itemList.value) {
      if (item.selectedMatch) {
        items.value[item.id] = { ...item, selected: !allSelected }
      }
    }
    _persistMatches()
  }

  // ─── Import ───────────────────────────────────────────────────────────────

  // Enrich metadata with full Audible data before adding to library.
  // Search results often have authors: [{ asin, name: undefined }] — the full
  // metadata fetch is the only way to get real author/narrator names.
  async function _enrichMetadata(match: SearchResult): Promise<AudibleBookMetadata> {
    // A match saved before regions were recorded has none: use (and keep) the configured region
    const region = match.region || (await _configuredRegion())
    const base = { ...matchToMetadata(match), region }
    if (!match.asin) return base
    const notFound = new MatchRecordNotFoundError(
      `Audible ${regionLabel(region)} has no record for ${match.asin}. ` +
        'Use "Search for a match" to pick the book again, in the right region.',
    )
    type AudiblePayload = {
      asin?: string
      title?: string
      authors?: { name?: string }[]
      narrators?: { name?: string }[]
      series?: SeriesEntry[]
    }
    let resp: { source?: string; metadata?: AudiblePayload } | AudiblePayload
    try {
      resp = await apiService.getAudibleMetadata<
        { source?: string; metadata?: AudiblePayload } | AudiblePayload
      >(match.asin, region)
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 404) throw notFound
      throw new Error(`Audible metadata lookup failed: ${(e as Error)?.message ?? 'unknown error'}`)
    }
    const raw = recordOfResponse<AudiblePayload>(resp)
    if (isEmptyRecord(raw)) throw notFound
    const enrichedAuthors = (raw.authors ?? []).map((a) => a?.name ?? '').filter(Boolean)
    const enrichedNarrators = (raw.narrators ?? []).map((n) => n?.name ?? '').filter(Boolean)
    // The product record is the better source of series data than the search match, and
    // its memberships and legacy scalars have to move together.
    const enrichedSeries = buildSeriesFields(raw.series)
    return {
      ...base,
      ...(enrichedAuthors.length > 0 ? { authors: enrichedAuthors } : {}),
      ...(enrichedNarrators.length > 0 ? { narrators: enrichedNarrators } : {}),
      ...(enrichedSeries.seriesMemberships ? enrichedSeries : {}),
    }
  }

  async function importSelected(
    rootFolderPath: string,
    qualityProfileId?: number,
  ): Promise<{ imported: number; errors: string[]; warnings: string[] }> {
    const toImport = itemList.value.filter((i) => i.selected && i.selectedMatch)
    importErrors.value = []
    const warnings: string[] = []
    let imported = 0

    for (const item of toImport) {
      const match = item.selectedMatch!
      const importAction = action.value
      try {
        let audiobookId: number
        let expectedBasePath: string | undefined
        try {
          const metadata = await _enrichMetadata(match)
          const sanitizedMatch = {
            ...match,
            genres: normalizeGenres(match.genres),
            series: Array.isArray(match.series)
              ? ((match.series as Array<{ name?: string }>)[0]?.name ?? undefined)
              : match.series,
          }
          const { audiobook } = await apiService.addToLibrary(metadata, {
            monitored: monitor.value != 'none',
            qualityProfileId,
            ...(importAction === 'none'
              ? { destinationPath: item.folderPath }
              : { destinationRoot: rootFolderPath }),
            searchResult: sanitizedMatch,
          })
          audiobookId = audiobook.id
          expectedBasePath = audiobook.basePath
        } catch (e: unknown) {
          // 409 = book already in library, extract existing audiobook from response body
          const err = e as { status?: number; body?: unknown }
          const profileError = getApiValidationError(e, 'qualityProfileId')
          if (profileError) throw new Error(profileError.message)
          if (err?.status === 409 && err?.body) {
            const body = typeof err.body === 'string' ? JSON.parse(err.body) : err.body
            if (body?.audiobook?.id) {
              audiobookId = body.audiobook.id
              // Keep authoritative placement, or let the server prepare an empty book
              // under its filesystem and audiobook locks. Never swallow a failed relocation.
              if (importAction !== 'none' && rootFolderPath) {
                expectedBasePath = (
                  await apiService.prepareLibraryImportDestination(audiobookId, rootFolderPath)
                ).target
              }
            } else {
              throw e
            }
          } else {
            throw e
          }
        }
        if (importAction !== 'none' && !expectedBasePath?.trim()) {
          throw new Error('The server did not confirm the audiobook library folder.')
        }
        const importResult = await apiService.startManualImport({
          path: item.folderPath,
          mode: 'interactive',
          action: importAction,
          includeCompanionFiles: importAction !== 'none',
          cleanupEmptySourceFolders: importAction === 'move',
          items: item.sourceFiles.map((fullPath) => ({
            fullPath,
            matchedAudiobookId: audiobookId,
            ...(importAction !== 'none' ? { expectedBasePath } : {}),
          })),
        })
        const failedResult = importResult.results?.find((result) => !result.success)
        if (failedResult || importResult.importedCount !== item.sourceFiles.length) {
          const reason = failedResult?.error ?? failedResult?.skipReason
          throw new Error(
            reason ??
              `Only ${importResult.importedCount} of ${item.sourceFiles.length} file(s) were imported`,
          )
        }

        for (const result of importResult.results ?? []) {
          if (result.success && result.warning && !warnings.includes(result.warning)) {
            warnings.push(result.warning)
          }
        }

        // Remove imported item from store only after the backend confirms every
        // source file represented by this book row was registered successfully.
        const updated = { ...items.value }
        delete updated[item.id]
        items.value = updated
        _persistMatches()
        imported++
      } catch (e) {
        if (e instanceof MatchRecordNotFoundError) {
          // Leave the row unresolved, with the reason, rather than import a book with no metadata.
          // Only if it still holds the match that failed: a match chosen meanwhile stays.
          const current = items.value[item.id]
          if (current && current.selectedMatch === match) {
            items.value = {
              ...items.value,
              [item.id]: {
                ...current,
                selectedMatch: null,
                hasSearched: true,
                selected: false,
                matchError: e.message,
              },
            }
            _persistMatches()
          }
        }
        const msg = `${item.folderName}: ${(e as Error)?.message ?? 'Import failed'}`
        importErrors.value.push(msg)
        logger.debug('[libraryImport] Import error:', msg)
      }
    }

    return { imported, errors: importErrors.value, warnings }
  }

  return {
    // State
    items,
    lookupQueue,
    isProcessing,
    findMatchSearching,
    findMatchSearchStarted,
    findMatchSearchEnded,
    rootFolderId,
    resultsLoaded,
    scanStatus,
    scanTask,
    scanHistory,
    scanTaskActive,
    scanWarnings,
    lastScannedAt,
    action,
    destinationFolderId,
    qualityProfileId,
    monitor,
    metadataFetchCount,
    importErrors,
    // Computed
    itemList,
    selectedCount,
    hasUnprocessedItems,
    processedCount,
    matchedCount,
    // Actions
    initFromRootFolder,
    triggerScan,
    cancelScan,
    dismissScan,
    deleteScans,
    latestScanOf,
    checkScanResults,
    startProcessing,
    stopProcessing,
    processNext,
    searchInRegion,
    configuredRegion: _configuredRegion,
    selectMatch,
    clearMatch,
    toggleSelect,
    toggleSelectAll,
    importSelected,
  }
})
