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
import { disposeStores, resetHarness } from './support/libraryImportScanHarness'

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

  it('imports a match picked from an ASIN search with its series, genres and year', async () => {
    // What the metadata endpoint answers for an ASIN (Add New's ASIN search, used by Find Match)
    getAudibleMetadata.mockResolvedValue({
      source: 'audible',
      metadata: {
        asin: 'B008DFUGCQ',
        title: 'A Princess of Mars',
        authors: [{ name: 'Edgar Rice Burroughs' }],
        narrators: [{ name: 'Bob Thomley' }],
        series: [{ name: 'Barsoom', asin: 'B007D0J4H0', position: '1' }],
        genres: [{ asin: '1', name: 'Science Fiction', type: 'Genres' }],
        releaseDate: '2012-06-23',
      },
    })
    const { useSearch } = await import('@/composables/useSearch')
    const search = useSearch()
    search.searchQuery.value = 'B008DFUGCQ'
    search.searchLanguage.value = 'us'
    const [picked] = (await search.performSearch()) as SearchResult[]
    expect(picked).toMatchObject({
      series: 'Barsoom',
      seriesNumber: '1',
      seriesAsin: 'B007D0J4H0',
      genres: ['Science Fiction'],
      releaseDate: '2012-06-23',
    })

    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    store.items = {
      '/incoming/Mars/01.m4b': {
        id: '/incoming/Mars/01.m4b',
        fullPath: '/incoming/Mars/01.m4b',
        sourceFiles: ['/incoming/Mars/01.m4b'],
        folderPath: '/incoming/Mars',
        relativePath: 'Mars',
        folderName: 'Mars',
        format: 'M4B',
        fileCount: 1,
        selectedMatch: { ...picked!, region: 'us' },
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'move'
    await store.importSelected('/library', 17)

    expect(addToLibrary).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'A Princess of Mars',
        series: 'Barsoom',
        seriesNumber: '1',
        seriesAsin: 'B007D0J4H0',
        genres: ['Science Fiction'],
        publishYear: '2012',
      }),
      expect.objectContaining({ qualityProfileId: 17 }),
    )
  })

  it('submits every grouped source file during import', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    store.items = {
      'C:\\incoming\\Part 1.mp3': {
        id: 'C:\\incoming\\Part 1.mp3',
        fullPath: 'C:\\incoming\\Part 1.mp3',
        sourceFiles: [
          'C:\\incoming\\Part 1.mp3',
          'C:\\incoming\\Part 2.mp3',
          'C:\\incoming\\Part 10.mp3',
        ],
        folderPath: 'C:\\incoming',
        relativePath: 'Ordered Book',
        folderName: 'Ordered Book',
        format: 'MP3',
        fileCount: 3,
        selectedMatch: {
          title: 'Ordered Book',
          authors: [],
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }

    store.action = 'move'
    startManualImport.mockResolvedValueOnce({
      importedCount: 3,
      totalCount: 3,
      results: [
        {
          success: true,
          sourcePath: 'C:\\incoming\\Part 1.mp3',
          destinationPath: 'D:\\library\\Ordered Book\\Part 1.mp3',
          warning: 'The source file was retained because source cleanup could not be proven safe.',
        },
      ],
    })

    const result = await store.importSelected('D:\\library')

    expect(addToLibrary).toHaveBeenCalledTimes(1)
    expect(addToLibrary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ destinationRoot: 'D:\\library' }),
    )
    expect(addToLibrary.mock.calls[0]?.[1]).not.toHaveProperty('destinationPath')
    expect(startManualImport).toHaveBeenCalledTimes(1)
    expect(startManualImport).toHaveBeenCalledWith({
      path: 'C:\\incoming',
      mode: 'interactive',
      action: 'move',
      includeCompanionFiles: true,
      cleanupEmptySourceFolders: true,
      items: [
        {
          fullPath: 'C:\\incoming\\Part 1.mp3',
          matchedAudiobookId: 42,
          expectedBasePath: '/library/Book',
        },
        {
          fullPath: 'C:\\incoming\\Part 2.mp3',
          matchedAudiobookId: 42,
          expectedBasePath: '/library/Book',
        },
        {
          fullPath: 'C:\\incoming\\Part 10.mp3',
          matchedAudiobookId: 42,
          expectedBasePath: '/library/Book',
        },
      ],
    })
    expect(result.warnings).toEqual([
      'The source file was retained because source cleanup could not be proven safe.',
    ])
  })

  it('registers files in place using the discovered book folder and backend success result', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    store.items = {
      '/audiobooks/Author/Book/Book.m4b': {
        id: '/audiobooks/Author/Book/Book.m4b',
        fullPath: '/audiobooks/Author/Book/Book.m4b',
        sourceFiles: ['/audiobooks/Author/Book/Book.m4b'],
        folderPath: '/audiobooks/Author/Book',
        relativePath: 'Author/Book',
        folderName: 'Book',
        format: 'M4B',
        fileCount: 1,
        selectedMatch: {
          title: 'Book',
          authors: [{ name: 'Author' }],
          lengthMinutes: 600,
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'none'
    startManualImport.mockResolvedValueOnce({
      importedCount: 1,
      totalCount: 1,
      results: [
        {
          success: true,
          sourcePath: '/audiobooks/Author/Book/Book.m4b',
          destinationPath: '/audiobooks/Author/Book/Book.m4b',
        },
      ],
    })

    const result = await store.importSelected('')

    expect(addToLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ runtime: 600 }),
      expect.objectContaining({
        destinationPath: '/audiobooks/Author/Book',
      }),
    )
    expect(startManualImport).toHaveBeenCalledWith({
      path: '/audiobooks/Author/Book',
      mode: 'interactive',
      action: 'none',
      includeCompanionFiles: false,
      cleanupEmptySourceFolders: false,
      items: [
        {
          fullPath: '/audiobooks/Author/Book/Book.m4b',
          matchedAudiobookId: 42,
        },
      ],
    })
    expect(result).toEqual({ imported: 1, errors: [], warnings: [] })
    expect(store.itemList).toHaveLength(0)
  })

  it('keeps the library import item when the backend skips in-place registration', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    store.items = {
      '/audiobooks/Author/Book/Book.m4b': {
        id: '/audiobooks/Author/Book/Book.m4b',
        fullPath: '/audiobooks/Author/Book/Book.m4b',
        sourceFiles: ['/audiobooks/Author/Book/Book.m4b'],
        folderPath: '/audiobooks/Author/Book',
        relativePath: 'Author/Book',
        folderName: 'Book',
        format: 'M4B',
        fileCount: 1,
        selectedMatch: {
          title: 'Book',
          authors: [{ name: 'Author' }],
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'none'
    startManualImport.mockResolvedValueOnce({
      importedCount: 0,
      totalCount: 1,
      results: [
        {
          success: false,
          skipped: true,
          skipReason: 'The existing file could not be registered safely in place.',
        },
      ],
    })

    const result = await store.importSelected('')

    expect(result.imported).toBe(0)
    expect(result.errors).toEqual([
      'Book: The existing file could not be registered safely in place.',
    ])
    expect(store.itemList).toHaveLength(1)
  })

  it('keeps a multi-file book selected when only part of the backend registration succeeds', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    store.items = {
      '/audiobooks/Author/Book/Part 1.m4b': {
        id: '/audiobooks/Author/Book/Part 1.m4b',
        fullPath: '/audiobooks/Author/Book/Part 1.m4b',
        sourceFiles: ['/audiobooks/Author/Book/Part 1.m4b', '/audiobooks/Author/Book/Part 2.m4b'],
        folderPath: '/audiobooks/Author/Book',
        relativePath: 'Author/Book',
        folderName: 'Book',
        format: 'M4B',
        fileCount: 2,
        selectedMatch: {
          title: 'Book',
          authors: [{ name: 'Author' }],
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'none'
    startManualImport.mockResolvedValueOnce({
      importedCount: 1,
      totalCount: 2,
      results: [
        { success: true, sourcePath: '/audiobooks/Author/Book/Part 1.m4b' },
        {
          success: false,
          sourcePath: '/audiobooks/Author/Book/Part 2.m4b',
          error: 'The existing file could not be registered safely in place.',
        },
      ],
    })

    const result = await store.importSelected('')

    expect(result.imported).toBe(0)
    expect(result.errors).toHaveLength(1)
    expect(store.itemList).toHaveLength(1)
    expect(store.itemList[0]?.selected).toBe(true)
  })

  it.each(['none', 'move', 'hardlink/copy'] as const)(
    'uses guarded placement preparation for existing books with action %s',
    async (action) => {
      const { useLibraryImportStore } = await import('@/stores/libraryImport')
      const store = useLibraryImportStore()

      store.items = {
        '/audiobooks/Author/Book/Book.m4b': {
          id: '/audiobooks/Author/Book/Book.m4b',
          fullPath: '/audiobooks/Author/Book/Book.m4b',
          sourceFiles: ['/audiobooks/Author/Book/Book.m4b'],
          folderPath: '/audiobooks/Author/Book',
          relativePath: 'Author/Book',
          folderName: 'Book',
          format: 'M4B',
          fileCount: 1,
          selectedMatch: {
            title: 'Book',
            authors: [{ name: 'Author' }],
          } as unknown as SearchResult,
          hasSearched: true,
          isSearching: false,
          selected: true,
        },
      }
      store.action = action
      addToLibrary.mockRejectedValueOnce({
        status: 409,
        body: { audiobook: { id: 77 } },
      })
      startManualImport.mockResolvedValueOnce({
        importedCount: 1,
        totalCount: 1,
        results: [{ success: true }],
      })

      const result = await store.importSelected('/library')

      expect(updateAudiobook).not.toHaveBeenCalled()
      expect(prepareLibraryImportDestination.mock.calls).toEqual(
        action === 'none' ? [] : [[77, '/library']],
      )
      expect(startManualImport).toHaveBeenCalledWith(
        expect.objectContaining({
          action,
          items: [
            {
              fullPath: '/audiobooks/Author/Book/Book.m4b',
              matchedAudiobookId: 77,
              ...(action !== 'none' ? { expectedBasePath: '/library/Book' } : {}),
            },
          ],
        }),
      )
      expect(result.imported).toBe(1)
    },
  )

  it.each(['move', 'hardlink/copy'] as const)(
    'does not import when destination preparation fails with action %s',
    async (action) => {
      const { useLibraryImportStore } = await import('@/stores/libraryImport')
      const store = useLibraryImportStore()
      store.action = action
      store.items = {
        '/audiobooks/Author/Book/Book.m4b': {
          id: '/audiobooks/Author/Book/Book.m4b',
          fullPath: '/audiobooks/Author/Book/Book.m4b',
          sourceFiles: ['/audiobooks/Author/Book/Book.m4b'],
          folderPath: '/audiobooks/Author/Book',
          relativePath: 'Author/Book',
          folderName: 'Book',
          format: 'M4B',
          fileCount: 1,
          selectedMatch: { title: 'Book', authors: [] } as unknown as SearchResult,
          hasSearched: true,
          isSearching: false,
          selected: true,
        },
      }
      startManualImport.mockClear()
      addToLibrary.mockRejectedValueOnce({ status: 409, body: { audiobook: { id: 77 } } })
      prepareLibraryImportDestination.mockRejectedValueOnce(
        new Error('Move the existing audiobook first.'),
      )
      const blocked = await store.importSelected('/library')
      expect(blocked.imported).toBe(0)
      expect(blocked.errors).toEqual(['Book: Move the existing audiobook first.'])
      expect(startManualImport).not.toHaveBeenCalled()
    },
  )
})
