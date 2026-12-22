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

  it('shows lookup validation details without logging the response', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const { logger } = await import('@/utils/logger')
    const store = useLibraryImportStore()
    savedMatchWithoutRegion(store)
    getAudibleMetadata.mockRejectedValueOnce(
      Object.assign(new Error('API error: 400'), {
        status: 400,
        body: JSON.stringify({ message: 'Choose another region' }),
      }),
    )
    const { errors } = await store.importSelected('/media/audiobooks')
    expect(errors[0]).toContain('Audible metadata lookup failed: Choose another region')
    expect(logger.debug).toHaveBeenLastCalledWith('[libraryImport] Import error:', {
      category: 'Error',
      statusCode: 400,
    })
  })

  it('keeps the match but does not import when the metadata lookup fails for another reason', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    getAudibleMetadata.mockRejectedValue(
      Object.assign(new Error('Too Many Requests'), { status: 429 }),
    )
    savedMatchWithoutRegion(store)

    const { imported, errors } = await store.importSelected('/media/audiobooks')

    expect(addToLibrary).not.toHaveBeenCalled()
    expect(imported).toBe(0)
    expect(errors[0]).toContain('Too Many Requests')
    const row = store.items['/incoming/Princess/01.mp3']
    expect(row?.selectedMatch?.asin).toBe('B008DFUGCQ')
    expect(row?.matchError).toBeUndefined()
  })

  it('keeps a match picked while the failing lookup of the previous one was pending', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    let answerFrench: (error: Error) => void = () => {}
    getAudibleMetadata.mockImplementation(
      () => new Promise((_resolve, reject) => (answerFrench = reject)),
    )
    savedMatchWithoutRegion(store)

    const importing = store.importSelected('/media/audiobooks')
    await vi.waitFor(() => expect(getAudibleMetadata).toHaveBeenCalledWith('B008DFUGCQ', 'fr'))
    // The user picks the US record before the French lookup answers
    store.selectMatch('/incoming/Princess/01.mp3', {
      title: 'A Princess of Mars',
      asin: 'B008DFUGCQ',
      region: 'us',
    } as unknown as SearchResult)
    answerFrench(Object.assign(new Error('Not Found'), { status: 404 }))
    await importing

    const row = store.items['/incoming/Princess/01.mp3']
    expect(row?.selectedMatch?.region).toBe('us')
    expect(row?.matchError).toBeUndefined()
  })

  it('clears the reason once a new match is picked', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    getAudibleMetadata.mockRejectedValue(Object.assign(new Error('Not Found'), { status: 404 }))
    savedMatchWithoutRegion(store)
    await store.importSelected('/media/audiobooks')

    store.selectMatch('/incoming/Princess/01.mp3', {
      title: 'A Princess of Mars',
      asin: 'B008DFUGCQ',
      region: 'us',
    } as unknown as SearchResult)

    const row = store.items['/incoming/Princess/01.mp3']
    expect(row?.matchError).toBeUndefined()
    expect(row?.selectedMatch?.region).toBe('us')
  })

  it('fetches full metadata from the region the match came from', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    getAudibleMetadata.mockResolvedValue({ authors: [{ name: 'D. Rus' }], narrators: [] })
    store.items = {
      '/incoming/AlterWorld/01.mp3': {
        ...unsearchedItem('/incoming/AlterWorld/01.mp3'),
        selectedMatch: {
          title: 'AlterWorld',
          asin: 'B0H9MD3W8Q',
          authors: [],
          region: 'fr',
        } as unknown as SearchResult,
        hasSearched: true,
        selected: true,
      },
    }
    store.action = 'none'

    await store.importSelected('/media/audiobooks')

    expect(getAudibleMetadata).toHaveBeenCalledWith('B0H9MD3W8Q', 'fr')
    expect(addToLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ authors: ['D. Rus'], region: 'fr' }),
      expect.anything(),
    )
  })

  it('carries every series membership of a multi-series match into the add request', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    // A book can legitimately belong to more than one series. Audnexus returns these as
    // seriesPrimary/seriesSecondary and the backend builds one membership per entry, so the
    // import path has to send both rather than keeping only the first.
    store.items = {
      '/incoming/Two Series/Book.m4b': {
        id: '/incoming/Two Series/Book.m4b',
        fullPath: '/incoming/Two Series/Book.m4b',
        sourceFiles: ['/incoming/Two Series/Book.m4b'],
        folderPath: '/incoming/Two Series',
        relativePath: 'Two Series',
        folderName: 'Two Series',
        format: 'M4B',
        fileCount: 1,
        selectedMatch: {
          title: 'She And Allan',
          authors: [{ name: 'H. Rider Haggard' }],
          series: [
            { asin: 'B01E633FQM', name: 'Ayesha', position: '0' },
            { asin: 'B01F5TL5K4', name: 'Allan Quatermain' },
          ],
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'none'

    await store.importSelected('')

    const metadata = addToLibrary.mock.calls[0][0]
    expect(metadata.seriesMemberships).toEqual([
      {
        seriesName: 'Ayesha',
        seriesNumber: '0',
        seriesAsin: 'B01E633FQM',
        isPrimary: true,
        sortOrder: 0,
      },
      {
        seriesName: 'Allan Quatermain',
        seriesAsin: 'B01F5TL5K4',
        isPrimary: false,
        sortOrder: 1,
      },
    ])
    // The primary is still mirrored onto the legacy scalars.
    expect(metadata.series).toBe('Ayesha')
    expect(metadata.seriesNumber).toBe('0')
  })

  it('drops a series asin that is really the series name', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    // When the search endpoint cannot re-fetch the book by ASIN it synthesizes a single
    // series entry whose `asin` is a copy of the series name. That must not be persisted
    // as a series ASIN.
    store.items = {
      '/incoming/Fallback/Book.m4b': {
        id: '/incoming/Fallback/Book.m4b',
        fullPath: '/incoming/Fallback/Book.m4b',
        sourceFiles: ['/incoming/Fallback/Book.m4b'],
        folderPath: '/incoming/Fallback',
        relativePath: 'Fallback',
        folderName: 'Fallback',
        format: 'M4B',
        fileCount: 1,
        selectedMatch: {
          title: 'Fallback Book',
          authors: [{ name: 'Author' }],
          series: [{ asin: 'Some Series', name: 'Some Series', position: '2' }],
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'none'

    await store.importSelected('')

    const metadata = addToLibrary.mock.calls[0][0]
    expect(metadata.seriesMemberships).toEqual([
      {
        seriesName: 'Some Series',
        seriesNumber: '2',
        seriesAsin: undefined,
        isPrimary: true,
        sortOrder: 0,
      },
    ])
  })

  it('takes the series memberships of the enriched product over the search match', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    // The search match knows one series; the product lookup knows the book is in two.
    getAudibleMetadata.mockResolvedValue({
      source: 'Audible',
      metadata: {
        authors: [{ name: 'Author' }],
        series: [
          { asin: 'B01E633FQM', name: 'Ayesha', position: '0' },
          { asin: 'B01F5TL5K4', name: 'Allan Quatermain' },
        ],
      },
    })

    store.items = {
      '/incoming/Enriched/Book.m4b': {
        id: '/incoming/Enriched/Book.m4b',
        fullPath: '/incoming/Enriched/Book.m4b',
        sourceFiles: ['/incoming/Enriched/Book.m4b'],
        folderPath: '/incoming/Enriched',
        relativePath: 'Enriched',
        folderName: 'Enriched',
        format: 'M4B',
        fileCount: 1,
        selectedMatch: {
          asin: 'B000000001',
          title: 'Enriched Book',
          authors: [],
          series: [{ asin: 'B01E633FQM', name: 'Ayesha', position: '0' }],
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'none'

    await store.importSelected('')

    const metadata = addToLibrary.mock.calls[0][0]
    expect(metadata.seriesMemberships).toEqual([
      {
        seriesName: 'Ayesha',
        seriesNumber: '0',
        seriesAsin: 'B01E633FQM',
        isPrimary: true,
        sortOrder: 0,
      },
      {
        seriesName: 'Allan Quatermain',
        seriesAsin: 'B01F5TL5K4',
        isPrimary: false,
        sortOrder: 1,
      },
    ])
    // The legacy scalars agree with the primary membership rather than the older match.
    expect(metadata.series).toBe('Ayesha')
    expect(metadata.seriesNumber).toBe('0')
    expect(metadata.seriesAsin).toBe('B01E633FQM')
  })

  it('keeps the match series when the enriched product reports none', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    getAudibleMetadata.mockResolvedValue({
      source: 'Audible',
      metadata: {
        authors: [{ name: 'Author' }],
      },
    })

    store.items = {
      '/incoming/Enriched/Book.m4b': {
        id: '/incoming/Enriched/Book.m4b',
        fullPath: '/incoming/Enriched/Book.m4b',
        sourceFiles: ['/incoming/Enriched/Book.m4b'],
        folderPath: '/incoming/Enriched',
        relativePath: 'Enriched',
        folderName: 'Enriched',
        format: 'M4B',
        fileCount: 1,
        selectedMatch: {
          asin: 'B000000001',
          title: 'Enriched Book',
          authors: [],
          series: [{ asin: 'B01E633FQM', name: 'Ayesha', position: '0' }],
        } as unknown as SearchResult,
        hasSearched: true,
        isSearching: false,
        selected: true,
      },
    }
    store.action = 'none'

    await store.importSelected('')

    const metadata = addToLibrary.mock.calls[0][0]
    expect(metadata.seriesMemberships).toEqual([
      {
        seriesName: 'Ayesha',
        seriesNumber: '0',
        seriesAsin: 'B01E633FQM',
        isPrimary: true,
        sortOrder: 0,
      },
    ])
    expect(metadata.series).toBe('Ayesha')
  })
})
