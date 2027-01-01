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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActivePinia } from 'pinia'
import type { SearchResult } from '@/types'
import {
  advancedSearch,
  completedEvent,
  disposeStores,
  getUnmatchedResults,
  newStore,
  nextJobExternalIds,
  otherBrowser,
  own,
  resetHarness,
  scanEnds,
  serverPushes,
} from './support/libraryImportScanHarness'
import { savedMatchWithoutRegion, unsearchedItem } from './support/libraryImportStoreItems'

const startManualImport = vi.fn()
const addToLibrary = vi.fn()
const updateAudiobook = vi.fn()
const prepareLibraryImportDestination = vi.fn()
const getAudibleMetadata = vi.fn()

vi.mock('@/services/api', async () => {
  const harness = await import('./support/libraryImportScanHarness')
  return {
    apiService: {
      ...harness.apiModule.apiService,
      addToLibrary,
      updateAudiobook,
      prepareLibraryImportDestination,
      startManualImport,
      getAudibleMetadata,
    },
  }
})
vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

describe('library import store', () => {
  beforeEach(() => {
    resetHarness()
    addToLibrary.mockResolvedValue({ audiobook: { id: 42, basePath: '/library/Book' } })
    updateAudiobook.mockResolvedValue({})
    prepareLibraryImportDestination.mockResolvedValue({ target: '/library/Book' })
    startManualImport.mockResolvedValue({ importedCount: 3, totalCount: 3, results: [] })
    getAudibleMetadata.mockResolvedValue({})
  })

  afterEach(() => disposeStores(getActivePinia()))

  it('ignores the end of a scan that is not its own', async () => {
    const store = await newStore()
    nextJobExternalIds('own-job')
    getUnmatchedResults.mockResolvedValue({
      status: 'Completed',
      completedAt: '2026-10-21T10:42:00Z',
      warnings: ['One path could not be read and was skipped.'],
      items: [
        {
          fullPath: 'C:\\incoming\\Book A.mp3',
          sourceFiles: ['C:\\incoming\\Book A.mp3'],
          bookFolder: 'C:\\incoming',
          relativePath: 'Book A',
          title: 'Book A',
          author: 'Author A',
          series: null,
          asin: null,
          format: 'MP3',
          fileCount: 1,
        },
      ],
    })

    await store.triggerScan(1)
    // Another browser's scan of the same folder ends first: its end is not this page's
    serverPushes(completedEvent('foreign-job', 3, {}, { origin: otherBrowser }))
    scanEnds('own-job', 1, own)

    await vi.waitFor(() => expect(store.scanStatus).toBe('done'))
    expect(getUnmatchedResults).not.toHaveBeenCalledWith('foreign-job')
    expect(getUnmatchedResults).toHaveBeenCalledWith('own-job')
    expect(Object.keys(store.items)).toEqual(['C:\\incoming\\Book A.mp3'])
    expect(store.scanWarnings).toEqual(['One path could not be read and was skipped.'])
  })

  it('prefers detected title and author for automatic matching before folder fallback', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    advancedSearch.mockResolvedValue([
      {
        title: 'Jack of Shadows',
        asin: 'B00TEST010',
        runtime: 600,
        authors: [{ name: 'Roger Zelazny' }],
      },
    ])

    store.items = {
      'C:\\incoming\\Chapter 01.mp3': {
        id: 'C:\\incoming\\Chapter 01.mp3',
        fullPath: 'C:\\incoming\\Chapter 01.mp3',
        sourceFiles: ['C:\\incoming\\Chapter 01.mp3'],
        folderPath: 'C:\\incoming',
        relativePath: 'test-import',
        folderName: 'test-import',
        detectedTitle: 'Jack of Shadows',
        detectedAuthor: 'Roger Zelazny',
        detectedDurationSeconds: 36000,
        format: 'MP3',
        fileCount: 1,
        selectedMatch: null,
        hasSearched: false,
        isSearching: false,
        selected: false,
      },
    }

    store.startProcessing()
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))

    expect(advancedSearch).toHaveBeenCalledWith({
      title: 'Jack of Shadows',
      author: 'Roger Zelazny',
      cap: 5,
      region: 'fr',
    })
    expect(store.items['C:\\incoming\\Chapter 01.mp3']?.selectedMatch?.title).toBe(
      'Jack of Shadows',
    )
  })

  it('matches in the configured region and keeps that region on the match', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    advancedSearch.mockResolvedValue([{ title: 'AlterWorld', asin: 'B0H9MD3W8Q', authors: [] }])
    store.items = {
      '/incoming/AlterWorld/01.mp3': unsearchedItem('/incoming/AlterWorld/01.mp3', 'B0H9MD3W8Q'),
    }

    store.startProcessing()
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))

    expect(advancedSearch).toHaveBeenCalledTimes(1)
    expect(advancedSearch).toHaveBeenCalledWith({ asin: 'B0H9MD3W8Q', cap: 5, region: 'fr' })
    expect(store.items['/incoming/AlterWorld/01.mp3']?.selectedMatch?.region).toBe('fr')
  })

  it('searches the configured region only and never switches catalogues on its own', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    advancedSearch.mockResolvedValue([])
    store.items = { '/incoming/AlterWorld/01.mp3': unsearchedItem('/incoming/AlterWorld/01.mp3') }

    store.startProcessing()
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))

    expect(advancedSearch).toHaveBeenCalledTimes(1)
    expect(advancedSearch).toHaveBeenCalledWith(expect.objectContaining({ region: 'fr' }))
    expect(store.items['/incoming/AlterWorld/01.mp3']?.selectedMatch).toBeNull()
  })

  it('treats empty "Unknown Title" stubs as no result', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    advancedSearch.mockResolvedValue([{ asin: 'B0BK9W82PQ', authors: [] }])
    store.items = {
      '/incoming/PH4/01.mp3': unsearchedItem('/incoming/PH4/01.mp3', 'B0BK9W82PQ'),
    }

    store.startProcessing()
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))

    expect(store.items['/incoming/PH4/01.mp3']?.selectedMatch).toBeNull()
  })

  it('searches the region the user picked and tags the results with it', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    advancedSearch.mockResolvedValue([
      { title: 'Primal Hunter 4', asin: 'B0BK9W82PQ', authors: [] },
      { asin: 'B0ZZZZZZZZ' },
    ])

    const results = await store.searchInRegion({ title: 'The Primal Hunter 4', cap: 5 }, 'us')

    expect(advancedSearch).toHaveBeenCalledWith({
      title: 'The Primal Hunter 4',
      cap: 5,
      region: 'us',
    })
    expect(results).toEqual([expect.objectContaining({ asin: 'B0BK9W82PQ', region: 'us' })])
  })

  it('keeps the configured region for a saved match that has none', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    getAudibleMetadata.mockResolvedValue({ authors: [{ name: 'D. Rus' }], narrators: [] })
    store.items = {
      '/incoming/AlterWorld/01.mp3': {
        ...unsearchedItem('/incoming/AlterWorld/01.mp3'),
        // saved before regions were recorded
        selectedMatch: {
          title: 'AlterWorld',
          asin: 'B0H9MD3W8Q',
          authors: [],
        } as unknown as SearchResult,
        hasSearched: true,
        selected: true,
      },
    }
    store.action = 'none'

    await store.importSelected('/media/audiobooks')

    expect(getAudibleMetadata).toHaveBeenCalledWith('B0H9MD3W8Q', 'fr')
    expect(addToLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ region: 'fr' }),
      expect.anything(),
    )
  })

  it.each([
    [
      'a 404',
      () =>
        getAudibleMetadata.mockRejectedValue(
          Object.assign(new Error('Not Found'), { status: 404 }),
        ),
    ],
    [
      'an empty record',
      () => getAudibleMetadata.mockResolvedValue({ asin: 'B008DFUGCQ', title: '' }),
    ],
  ])(
    'leaves a saved match unresolved, with the reason, when its region answers %s',
    async (_case, arrange) => {
      const { useLibraryImportStore } = await import('@/stores/libraryImport')
      const store = useLibraryImportStore()
      arrange()
      savedMatchWithoutRegion(store)

      const { imported, errors } = await store.importSelected('/media/audiobooks')

      expect(getAudibleMetadata).toHaveBeenCalledWith('B008DFUGCQ', 'fr')
      expect(addToLibrary).not.toHaveBeenCalled()
      expect(startManualImport).not.toHaveBeenCalled()
      expect(imported).toBe(0)
      expect(errors).toHaveLength(1)
      const row = store.items['/incoming/Princess/01.mp3']
      expect(row?.selectedMatch).toBeNull()
      expect(row?.selected).toBe(false)
      expect(row?.matchError).toContain('B008DFUGCQ')
      expect(row?.matchError).toContain('Search for a match')
    },
  )
})
