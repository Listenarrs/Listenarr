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
import { createScanTasks } from '@/stores/libraryImportScanTasks'
import { useScanJobsStore } from '@/stores/scanJobs'
import { ref, computed } from 'vue'
import {
  loadPersistedMatches,
  persistMatches as saveMatches,
  type PersistedEntry,
} from '@/utils/libraryImportPersistence'
import {
  directAsinOutcome,
  scanSnapshotChanged,
  verifiedAutomaticMatch,
} from '@/utils/libraryImportMatching'
import {
  importItemToLibrary,
  MatchRecordNotFoundError,
  MetadataLookupError,
} from '@/utils/libraryImportServer'
import { diagnosticFailure } from '@/services/diagnosticContext'
import { getApiDisplayMessage } from '@/services/apiErrors'
import {
  manualMatchAssessment,
  restoreImportItem,
  type ImportMatchAssessment,
  type LibraryImportItem,
} from '@/utils/libraryImportItems'
import { logger } from '@/utils/logger'
import { buildLibraryImportSearchParams } from '@/utils/libraryImportSearch'
import { searchCandidates, type SearchFields } from '@/services/audiobookSearch'
import {} from '@/utils/matching/confidence'
import { normalizeSearchRegion } from '@/utils/languageMapping'
import { useConfigurationStore } from '@/stores/configuration'
import type { SearchResult, UnmatchedFileItem, UnmatchedFilesResponse } from '@/types'

// The scans live in their own modules (stores/libraryImportScanTasks): their type and the history's
// length, said here too for the pages that use the store
export type { LibraryImportScanTask } from '@/utils/libraryImportScanTask'
export type { ImportMatchAssessment, LibraryImportItem } from '@/utils/libraryImportItems'
export { SCAN_HISTORY_SHOWN } from '@/utils/libraryImportScanTask'

export const useLibraryImportStore = defineStore('libraryImport', () => {
  const scanJobs = useScanJobsStore()
  const items = ref<Record<string, LibraryImportItem>>({})
  const lookupQueue = ref<string[]>([])
  const isProcessing = ref(false)
  // Find Match searches running in their modals: importing waits until none is left, so a row can't
  // be imported while its match is being chosen
  const findMatchSearchCount = ref(0)
  const findMatchSearching = computed(() => findMatchSearchCount.value > 0)
  const findMatchSearchStarted = () => void (findMatchSearchCount.value += 1)
  const findMatchSearchEnded = () =>
    void (findMatchSearchCount.value = Math.max(0, findMatchSearchCount.value - 1))
  // The root folder the page shows: its rows are the only ones in items
  const rootFolderId = ref<number | null>(null)
  // The folder shown has results: saved ones, or those of a scan that finished
  const resultsLoaded = ref(false)
  // The folder whose saved results were asked and answered: what its results area shows is known
  const loadedFolderId = ref<number | null>(null)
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

  // ─── Folder shown and its scans ──────────────────────────────────────────

  // Only the latest load of the folder shown may write its rows
  let currentLoad = 0
  // The load the user asked by showing the folder (page open, folder switch) is on its way: the area
  // shows its wheel meanwhile, not a state of the folder (the loads staging makes have their own)
  const loadingLoad = ref<number | null>(null)
  const folderLoading = computed(() => loadingLoad.value !== null)

  function _showFolder(folderId: number): number {
    // Start Matching works on the rows shown: another folder's rows replace them, so it stops
    if (folderId !== rootFolderId.value) {
      stopProcessing()
      items.value = {}
      lastScannedAt.value = null
      resultsLoaded.value = false
      loadedFolderId.value = null
    }
    rootFolderId.value = folderId
    scanWarnings.value = []
    return ++currentLoad
  }

  // Shows the folder and loads its saved results; the user's own showing of a folder is waited for
  // with the wheel (user: true)
  async function _loadFolder(id: number, user: boolean) {
    const load = _showFolder(id)
    if (user) loadingLoad.value = load
    try {
      const saved = await scanJobs.folderResults(id)
      if (load !== currentLoad) return
      lastScannedAt.value = saved.lastScannedAt ?? null
      scanWarnings.value = saved.warnings ?? []
      _populateFromItems(saved.items, loadPersistedMatches(id))
      // A past scan that found nothing is a result too
      resultsLoaded.value = saved.items.length > 0 || !!saved.lastScannedAt
      loadedFolderId.value = id
    } catch (e) {
      logger.debug('[libraryImport] Failed to load saved results:', e)
    } finally {
      if (loadingLoad.value === load) loadingLoad.value = null
    }
  }

  const initFromRootFolder = (id: number) => _loadFolder(id, true)

  // The server has no results for the folder shown: its rows go. The matches made stay saved, a new
  // scan bringing the same files back restores them
  function _clearResults(folderId: number) {
    if (rootFolderId.value !== folderId) return
    // A load of this folder still pending would bring the rows back
    ++currentLoad
    loadingLoad.value = null
    items.value = {}
    lastScannedAt.value = null
    scanWarnings.value = []
    resultsLoaded.value = false
  }

  // A scan's results, written to the rows when its folder is the one shown
  function _showScanResults(
    folderId: number,
    unmatchedResults: UnmatchedFilesResponse,
    finishedAt: string,
  ) {
    if (rootFolderId.value !== folderId) return
    _populateFromItems(unmatchedResults.items, loadPersistedMatches(folderId))
    // A load of this folder still pending would bring back older results
    ++currentLoad
    loadingLoad.value = null
    scanWarnings.value = unmatchedResults.warnings ?? []
    persistMatches()
    lastScannedAt.value = finishedAt
    resultsLoaded.value = true
  }

  // The scans themselves (stores/libraryImportScanTasks)
  const {
    scanTask,
    scanHistory,
    scanTaskActive,
    scanStatus,
    elsewhereScanning,
    resultsArea,
    resultsContent,
    resultsReveal,
    resultsGoneFolderId,
    setPageShown,
    resultsSeen,
    waitingAnsweredFor,
    triggerScan,
    cancelScan,
    stopWaitingForUser,
  } = createScanTasks({
    rootFolderId,
    resultsLoaded,
    matching: isProcessing,
    hasRows: computed(() => itemList.value.length > 0),
    rowCount: computed(() => itemList.value.length),
    lastScannedAt,
    loadedFolderId,
    showFolder: _showFolder,
    folderLoading,
    loadFolder: (folderId) => _loadFolder(folderId, false),
    clearResults: _clearResults,
    showScanResults: _showScanResults,
  })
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

  function persistMatches(): void {
    if (rootFolderId.value) saveMatches(rootFolderId.value, items.value)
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
          ? directAsinOutcome(results, item)
          : await verifiedAutomaticMatch(
              results,
              searchParams.title ?? '',
              item,
              await _configuredRegion(),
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
        if (scanSnapshotChanged(current, item)) {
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
        persistMatches()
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
    persistMatches()
  }

  function clearMatch(id: string) {
    const item = items.value[id]
    if (!item) return
    items.value[id] = { ...item, selectedMatch: null, selected: false, matchAssessment: undefined }
    persistMatches()
  }

  // ─── Selection ────────────────────────────────────────────────────────────

  function toggleSelect(id: string) {
    const item = items.value[id]
    if (!item) return
    items.value[id] = { ...item, selected: !item.selected }
    persistMatches()
  }

  function toggleSelectAll() {
    const allSelected = itemList.value.filter((i) => i.selectedMatch).every((i) => i.selected)
    for (const item of itemList.value) {
      if (item.selectedMatch) {
        items.value[item.id] = { ...item, selected: !allSelected }
      }
    }
    persistMatches()
  }

  // ─── Import ───────────────────────────────────────────────────────────────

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
        const itemWarnings = await importItemToLibrary(item, {
          rootFolderPath,
          qualityProfileId,
          monitored: monitor.value != 'none',
          action: importAction,
          configuredRegion: _configuredRegion,
        })
        for (const warning of itemWarnings) if (!warnings.includes(warning)) warnings.push(warning)

        // Remove imported item from store only after the backend confirms every
        // source file represented by this book row was registered successfully.
        const updated = { ...items.value }
        delete updated[item.id]
        items.value = updated
        persistMatches()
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
            persistMatches()
          }
        }
        const detail =
          e instanceof MetadataLookupError
            ? `${e.message}: ${getApiDisplayMessage(e.cause, 'unknown error')}`
            : getApiDisplayMessage(e, 'Import failed')
        importErrors.value.push(`${item.folderName}: ${detail}`)
        logger.debug(
          '[libraryImport] Import error:',
          diagnosticFailure(e instanceof MetadataLookupError ? e.cause : e),
        )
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
    elsewhereScanning,
    // What the results area shows (see utils/libraryImportResultsArea), changes of it staged
    resultsArea,
    // What the area has under its wheel while a scan runs (the area as it was), and what the wheel and
    // the reveal say (components/ui/ResultsReveal)
    resultsContent,
    resultsReveal,
    // The folder whose rows were cleared because the server has no results for it
    resultsGoneFolderId,
    // Library Import opened or left: its results are shown to the user while it is open
    setPageShown,
    // Whether the results are being looked at: Library Import open in a visible tab
    resultsSeen,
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
    // The scan this tab's start answer put in waiting (not saved)
    waitingAnsweredFor,
    // Resolves once the tab has the server's scans (a page that reads them waits for it)
    scansSynced: scanJobs.whenSynced,
    // Actions
    initFromRootFolder,
    triggerScan,
    cancelScan,
    stopWaitingForUser,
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
