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
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActivePinia } from 'pinia'
import type { SearchResult } from '@/types'
import {
  advancedSearch,
  cancelUnmatchedScan,
  completed,
  completedEvent,
  deferred,
  disposeStores,
  failedEvent,
  failUnmatchedScan,
  getSavedUnmatchedFiles,
  getUnmatchedResults,
  newStore,
  nextJobExternalIds,
  otherBrowser,
  own,
  resetHarness,
  running,
  scanEnds,
  scanUnmatchedFiles,
  serverPushes,
  serverSays,
  unmatchedFile,
} from './support/libraryImportScanHarness'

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

  describe('a scan is a task of the folder it was started on', () => {
    it('keeps running while another folder is shown, and writes its results to its own folder only', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      await store.triggerScan(1)
      expect(store.scanTask?.status).toBe('running')

      getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/2/B.mp3')] })
      await store.initFromRootFolder(2)
      expect(store.scanTaskActive).toBe(true)
      expect(store.scanStatus).toBe('done')

      serverSays(() => completed('job-1', '/srv/1/A.mp3'))
      scanEnds('job-1', undefined, own)
      await flushPromises()

      expect(store.scanTask).toMatchObject({ status: 'done', rootFolderId: 1, itemCount: 1 })
      expect(Object.keys(store.items)).toEqual(['/srv/2/B.mp3'])
      expect(localStorage.getItem('listenarr-import-matches-1')).toBeNull()
    })

    it('shows its results when its folder is shown again before it ends, over a slower load', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      await store.triggerScan(1)
      getSavedUnmatchedFiles.mockResolvedValue({ items: [] })
      await store.initFromRootFolder(2)
      const slowLoad = deferred<{ items: ReturnType<typeof unmatchedFile>[] }>()
      getSavedUnmatchedFiles.mockReturnValue(slowLoad.promise)
      const load = store.initFromRootFolder(1)
      expect(store.scanStatus).toBe('scanning')

      serverSays(() => completed('job-1', '/srv/1/A.mp3', '/srv/1/A2.mp3'))
      scanEnds('job-1', undefined, own)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      slowLoad.resolve({ items: [unmatchedFile('/srv/1/Old.mp3')] })
      await load

      expect(Object.keys(store.items)).toEqual(['/srv/1/A.mp3', '/srv/1/A2.mp3'])
      expect(store.lastScannedAt).toBe('2026-10-21T10:42:00Z')
    })

    it('cancels the scan on the server, and says so instead of the previous results', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      await store.triggerScan(1)
      getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/Saved.mp3')] })

      await store.cancelScan()

      expect(cancelUnmatchedScan).toHaveBeenCalledWith('job-1')
      expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
      expect(Object.keys(store.items)).toEqual([])
    })

    it('ends canceled here, without bringing back the previous results', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      getSavedUnmatchedFiles.mockClear()

      await store.cancelScan()

      expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
    })

    // Whether a Scan started a scan: the page says a scan is already running when it did not
    it('says whether it started a scan', async () => {
      const store = await newStore()

      await expect(store.triggerScan(1)).resolves.toBe(true)
      await expect(store.triggerScan(2)).resolves.toBe(false)
    })

    // One scan at a time: a Scan while one runs never starts another, nor cancels it (the page
    // says a scan is already running)
    it('starts no scan of another folder while a scan runs', async () => {
      const store = await newStore()
      await store.triggerScan(1)

      await store.triggerScan(2)

      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(cancelUnmatchedScan).not.toHaveBeenCalled()
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
    })

    it('does not start a second scan of the folder already being scanned', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      await store.triggerScan(1)

      await store.triggerScan(1)

      expect(scanUnmatchedFiles).toHaveBeenCalledTimes(1)
      expect(cancelUnmatchedScan).not.toHaveBeenCalled()
      expect(store.scanTask?.status).toBe('running')
    })

    it("does not show another folder's rows when the scan of a new one fails to start", async () => {
      const store = await newStore()
      getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/A.mp3')] })
      await store.initFromRootFolder(1)
      scanUnmatchedFiles.mockRejectedValue(Object.assign(new Error('offline'), { status: 500 }))

      await store.triggerScan(2)

      expect(store.scanTask).toMatchObject({ rootFolderId: 2, status: 'failed' })
      expect(failUnmatchedScan).toHaveBeenCalled()
      expect(store.itemList).toEqual([])
    })

    // A failure without a reason (an older server) is reported as scan-failed
    it.each([
      ['folder-changed', 'folder-changed'],
      [undefined, 'scan-failed'],
    ])('reports a failed scan with its reason (%s)', async (errorReason, reported) => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      await store.triggerScan(1)

      serverPushes(failedEvent('job-1', { error: 'The root folder is unavailable.', errorReason }))

      expect(store.scanTask).toMatchObject({
        status: 'failed',
        error: 'The root folder is unavailable.',
        errorReason: reported,
      })
      expect(store.scanStatus).toBe('idle')
    })

    it('names the folder it scans, so the task can be shown on any page', async () => {
      const { getRootFolders } = await import('./support/libraryImportScanHarness')
      getRootFolders.mockResolvedValue([
        { id: 1, name: 'Audiobooks A', path: '/srv/1' },
        { id: 2, name: '', path: '/srv/2' },
      ])
      const store = await newStore()
      nextJobExternalIds('job-1', 'job-2')

      await store.triggerScan(1)
      expect(store.scanTask?.folderName).toBe('Audiobooks A')
      expect(store.scanTask?.folderPath).toBe('/srv/1')

      scanEnds('job-1', undefined, own)
      await flushPromises()
      await store.triggerScan(2)
      expect(store.scanTask?.folderName).toBe('/srv/2')
    })

    describe('the scans the page knows', () => {
      it('leaves the earlier scan of its folder in the history when the server refuses its start', async () => {
        const store = await newStore()
        nextJobExternalIds('job-1', 'job-2')
        serverSays((jobExternalId: string) => completed(jobExternalId, '/srv/1/A.mp3'))
        await store.triggerScan(1)
        scanEnds('job-1', undefined, own)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        scanUnmatchedFiles.mockRejectedValue(
          Object.assign(new Error('refused'), { code: 'root_folder_scan_unavailable' }),
        )

        await store.triggerScan(1)

        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'failed' })
        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1' })
      })

      it('counts a past scan that found nothing as results', async () => {
        const store = await newStore()
        getSavedUnmatchedFiles.mockResolvedValue({
          lastScannedAt: '2026-10-21T10:42:00Z',
          warnings: [],
          items: [],
        })

        await store.initFromRootFolder(1)

        expect(store.scanStatus).toBe('done')
      })

      it('has no results for a folder never scanned', async () => {
        const store = await newStore()
        getSavedUnmatchedFiles.mockResolvedValue({ lastScannedAt: null, warnings: [], items: [] })

        await store.initFromRootFolder(1)

        expect(store.scanStatus).toBe('idle')
      })

      it('keeps the previous scans when a new one starts, newest first', async () => {
        const store = await newStore()
        serverSays((jobExternalId: string) => completed(jobExternalId))
        await store.triggerScan(1)
        scanEnds('job-1', undefined, own)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))

        await store.triggerScan(2)

        expect(store.scanTask?.jobExternalId).toBe('job-2')
        expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual(['job-1'])
      })

      it('keeps a scan canceled before another one starts', async () => {
        const store = await newStore()
        await store.triggerScan(1)
        await store.cancelScan()

        await store.triggerScan(2)

        expect(store.scanHistory.map((scan) => [scan.jobExternalId, scan.status])).toEqual([
          ['job-1', 'canceled'],
        ])
      })
    })

    it('keeps the matches already made in a folder it scans without loading it first', async () => {
      const store = await newStore()
      const match = { title: 'Book B', asin: 'B000000002' }
      localStorage.setItem(
        'listenarr-import-matches-2',
        JSON.stringify({
          '/srv/2/B.mp3': { selectedMatch: match, hasSearched: true, selected: true },
        }),
      )
      nextJobExternalIds('job-2')
      serverSays(() => completed('job-2', '/srv/2/B.mp3'))

      await store.triggerScan(2)
      scanEnds('job-2', undefined, own)

      await vi.waitFor(() =>
        expect(store.items['/srv/2/B.mp3']).toMatchObject({
          selectedMatch: match,
          hasSearched: true,
          selected: true,
        }),
      )
    })

    it('keeps the saved matches when a scan is canceled and its folder scanned again', async () => {
      const store = await newStore()
      const match = { title: 'Book A', asin: 'B000000001' }
      localStorage.setItem(
        'listenarr-import-matches-1',
        JSON.stringify({
          '/srv/1/A.mp3': { selectedMatch: match, hasSearched: true, selected: true },
        }),
      )
      serverSays((jobExternalId: string) =>
        jobExternalId === 'job-1' ? running('job-1') : completed(jobExternalId, '/srv/1/A.mp3'),
      )

      await store.triggerScan(1)
      await store.cancelScan()
      await store.triggerScan(1)
      scanEnds('job-2', undefined, own)

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      expect(store.items['/srv/1/A.mp3']).toMatchObject({ selectedMatch: match, selected: true })
      expect(JSON.parse(localStorage.getItem('listenarr-import-matches-1') ?? '{}')).toMatchObject({
        '/srv/1/A.mp3': { selectedMatch: match, selected: true },
      })
    })

    it('stops Start Matching when another folder is scanned, and drops the late answer of a row it no longer shows', async () => {
      const store = await newStore()
      getSavedUnmatchedFiles.mockResolvedValue({
        items: [unmatchedFile('/srv/5/B1.mp3'), unmatchedFile('/srv/5/B2.mp3')],
      })
      await store.initFromRootFolder(5)
      const firstSearch = deferred<SearchResult[]>()
      advancedSearch.mockReturnValueOnce(firstSearch.promise)
      nextJobExternalIds('job-4')
      serverSays(() => completed('job-4', '/srv/4/A.mp3'))

      store.startProcessing()
      await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
      await store.triggerScan(4)
      scanEnds('job-4', undefined, own)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      firstSearch.resolve([{ title: 'Book B1' } as SearchResult])
      await flushPromises()

      expect(Object.keys(store.items)).toEqual(['/srv/4/A.mp3'])
      expect(store.isProcessing).toBe(false)
      expect(advancedSearch).toHaveBeenCalledTimes(1)
      expect(
        Object.keys(JSON.parse(localStorage.getItem('listenarr-import-matches-4') ?? '{}')),
      ).toEqual(['/srv/4/A.mp3'])
    })

    it('keeps Start Matching going when the folder it matches is scanned again', async () => {
      const store = await newStore()
      localStorage.clear()
      const scanItems = [
        { ...unmatchedFile('/srv/5/B1.mp3'), title: 'Book B1', durationSeconds: 36000 },
        { ...unmatchedFile('/srv/5/B2.mp3'), title: 'Book B2', durationSeconds: 36000 },
      ]
      getSavedUnmatchedFiles.mockResolvedValue({ items: scanItems })
      await store.initFromRootFolder(5)
      const firstSearch = deferred<SearchResult[]>()
      advancedSearch.mockReturnValueOnce(firstSearch.promise)
      nextJobExternalIds('job-5')
      serverSays(() => ({
        ...completed('job-5', '/srv/5/B1.mp3', '/srv/5/B2.mp3'),
        items: scanItems,
      }))

      store.startProcessing()
      await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
      await store.triggerScan(5)
      scanEnds('job-5', undefined, own)
      firstSearch.resolve([{ asin: 'B00TEST001', title: 'Book B1', runtime: 600 } as SearchResult])

      await vi.waitFor(() => expect(store.isProcessing).toBe(false))
      expect(advancedSearch).toHaveBeenCalledTimes(2)
      expect(store.items['/srv/5/B1.mp3']?.selectedMatch?.title).toBe('Book B1')
    })

    it('does not let a stopped Start Matching run end the run started after it', async () => {
      const store = await newStore()
      getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/5/B1.mp3')] })
      await store.initFromRootFolder(5)
      const stoppedSearch = deferred<SearchResult[]>()
      const nextSearch = deferred<SearchResult[]>()
      advancedSearch
        .mockReturnValueOnce(stoppedSearch.promise)
        .mockReturnValueOnce(nextSearch.promise)

      store.startProcessing()
      await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
      store.stopProcessing()
      store.startProcessing()
      await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(2))
      stoppedSearch.resolve([])
      await flushPromises()
      expect(store.isProcessing).toBe(true)

      nextSearch.resolve([{ title: 'Book B1' } as SearchResult])
      await vi.waitFor(() => expect(store.isProcessing).toBe(false))
    })

    it("ignores a load's late saved results once another folder is shown", async () => {
      const store = await newStore()
      const firstLoad = deferred<{ items: ReturnType<typeof unmatchedFile>[] }>()
      getSavedUnmatchedFiles.mockImplementation((rootFolderId: number) =>
        rootFolderId === 1
          ? firstLoad.promise
          : Promise.resolve({ items: [unmatchedFile('/srv/2/B.mp3')] }),
      )

      const load = store.initFromRootFolder(1)
      await store.initFromRootFolder(2)
      firstLoad.resolve({ items: [unmatchedFile('/srv/1/A.mp3')] })
      await load

      expect(store.rootFolderId).toBe(2)
      expect(Object.keys(store.items)).toEqual(['/srv/2/B.mp3'])
    })
  })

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

  function unsearchedItem(id: string, detectedAsin?: string) {
    return {
      id,
      fullPath: id,
      sourceFiles: [id],
      folderPath: '/incoming/AlterWorld',
      relativePath: 'AlterWorld',
      folderName: 'AlterWorld',
      detectedTitle: 'AlterWorld',
      detectedAsin,
      format: 'MP3',
      fileCount: 1,
      selectedMatch: null,
      hasSearched: false,
      isSearching: false,
      selected: false,
    }
  }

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

  function savedMatchWithoutRegion(store: { items: unknown; action: unknown }) {
    store.items = {
      '/incoming/Princess/01.mp3': {
        ...unsearchedItem('/incoming/Princess/01.mp3'),
        // saved before regions were recorded
        selectedMatch: {
          title: 'A Princess of Mars',
          asin: 'B008DFUGCQ',
          authors: [],
        } as unknown as SearchResult,
        hasSearched: true,
        selected: true,
      },
    }
    store.action = 'none'
  }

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
