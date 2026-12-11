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
import { HTTP_NOT_FOUND } from '@/services/httpStatus'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import type { SearchResult } from '@/types'

const startManualImport = vi.fn()
const addToLibrary = vi.fn()
const updateAudiobook = vi.fn()
const prepareLibraryImportDestination = vi.fn()
const advancedSearch = vi.fn()
const scanUnmatchedFiles = vi.fn()
const getUnmatchedResults = vi.fn()
const getUnmatchedScanStatus = vi.fn()
const cancelUnmatchedScan = vi.fn()
const getSavedUnmatchedFiles = vi.fn()
const getAudibleMetadata = vi.fn()
const getApplicationSettings = vi.fn()
let unmatchedScanHandler:
  | ((payload: { jobExternalId: string; error?: string }) => void | Promise<void>)
  | null = null

vi.mock('@/services/api', () => ({
  apiService: {
    addToLibrary,
    updateAudiobook,
    prepareLibraryImportDestination,
    startManualImport,
    advancedSearch,
    getAudibleMetadata,
    getApplicationSettings,
    scanUnmatchedFiles,
    getUnmatchedResults,
    getUnmatchedScanStatus,
    cancelUnmatchedScan,
    getSavedUnmatchedFiles,
  },
}))

// SignalR: disconnected unless a test connects it (a followed scan then polls); every handler is
// kept so a test can send an event or a reconnection to all of them
const signalR = vi.hoisted(() => ({
  isConnected: false,
  scanComplete: new Set<(payload: { jobExternalId: string }) => void>(),
  connected: new Set<() => void>(),
  disconnected: new Set<() => void>(),
}))

vi.mock('@/services/signalr', () => ({
  signalRService: {
    get isConnected() {
      return signalR.isConnected
    },
    onUnmatchedScanComplete: vi.fn((handler) => {
      unmatchedScanHandler = handler
      signalR.scanComplete.add(handler)
      return () => {
        signalR.scanComplete.delete(handler)
        if (unmatchedScanHandler === handler) unmatchedScanHandler = null
      }
    }),
    onConnected: vi.fn((handler: () => void) => {
      signalR.connected.add(handler)
      return () => signalR.connected.delete(handler)
    }),
    onDisconnected: vi.fn((handler: () => void) => {
      signalR.disconnected.add(handler)
      return () => signalR.disconnected.delete(handler)
    }),
  },
}))

// The job external ids the page makes: job-1, job-2... in order, unless a test queues its own
const madeJobExternalIds = vi.hoisted(() => ({ queued: [] as string[], count: 0 }))
vi.mock('@/utils/uuid', () => ({
  randomUuid: () => madeJobExternalIds.queued.shift() ?? `job-${++madeJobExternalIds.count}`,
}))
function nextJobExternalIds(...jobExternalIds: string[]) {
  madeJobExternalIds.queued.push(...jobExternalIds)
}

vi.mock('@/utils/logger', () => ({
  logger: {
    debug: vi.fn(),
  },
}))

describe('library import store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    madeJobExternalIds.queued = []
    madeJobExternalIds.count = 0
    // The server takes the page's job external id and answers it back
    scanUnmatchedFiles.mockImplementation(async (_rootFolderId: number, jobExternalId: string) => ({
      jobExternalId,
    }))
    unmatchedScanHandler = null
    signalR.isConnected = false
    signalR.scanComplete.clear()
    signalR.connected.clear()
    signalR.disconnected.clear()
    setActivePinia(createPinia())
    addToLibrary.mockResolvedValue({ audiobook: { id: 42, basePath: '/library/Book' } })
    updateAudiobook.mockResolvedValue({})
    prepareLibraryImportDestination.mockResolvedValue({ target: '/library/Book' })
    startManualImport.mockResolvedValue({ importedCount: 3, totalCount: 3, results: [] })
    advancedSearch.mockResolvedValue([])
    getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })
    getApplicationSettings.mockResolvedValue({ defaultSearchRegion: 'fr' })
    getAudibleMetadata.mockResolvedValue({})
    cancelUnmatchedScan.mockResolvedValue({ status: 'Canceled' })
    getUnmatchedScanStatus.mockReset()
    getUnmatchedScanStatus.mockResolvedValue({ status: 'Completed' })
    localStorage.clear()
    sessionStorage.clear()
    // A scan still running when a test ends must not keep polling into the next one
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  })

  afterEach(() => {
    // A test's store, and the timers it set, end with it
    const pinia = getActivePinia() as unknown as
      | { _s: Map<string, { $dispose(): void }> }
      | undefined
    for (const store of [...(pinia?._s.values() ?? [])]) store.$dispose()
    vi.useRealTimers()
  })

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
    const unmatchedFile = (fullPath: string) => ({
      fullPath,
      sourceFiles: [fullPath],
      bookFolder: '/srv',
      relativePath: fullPath,
      title: fullPath,
      author: null,
      series: null,
      asin: null,
      format: 'MP3',
      fileCount: 1,
    })
    const completed = (jobExternalId: string, ...fullPaths: string[]) => ({
      jobExternalId,
      status: 'Completed',
      error: null,
      completedAt: '2026-10-21T10:42:00Z',
      warnings: [],
      items: fullPaths.map(unmatchedFile),
    })
    const running = (jobExternalId: string) => ({ jobExternalId, status: 'Processing', items: [] })
    function deferred<T>() {
      let resolve!: (value: T) => void
      let reject!: (reason: unknown) => void
      const promise = new Promise<T>((settle, fail) => {
        resolve = settle
        reject = fail
      })
      return { promise, resolve, reject }
    }
    async function newStore() {
      const { useLibraryImportStore } = await import('@/stores/libraryImport')
      return useLibraryImportStore()
    }

    it('starts a scan of another folder once the running one is canceled, and ignores its late result', async () => {
      const store = await newStore()
      const firstCheck = deferred<ReturnType<typeof completed>>()
      getUnmatchedResults.mockImplementation((jobExternalId: string) =>
        jobExternalId === 'job-1'
          ? firstCheck.promise
          : Promise.resolve(completed(jobExternalId, '/srv/2/B.mp3')),
      )

      await store.triggerScan(1)
      await vi.waitFor(() => expect(getUnmatchedResults).toHaveBeenCalledWith('job-1'))
      await store.cancelScan()
      await store.triggerScan(2)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      firstCheck.resolve(completed('job-1', '/srv/1/A.mp3'))
      await flushPromises()

      expect(cancelUnmatchedScan).toHaveBeenCalledWith('job-1')
      expect(store.scanTask).toMatchObject({
        rootFolderId: 2,
        jobExternalId: 'job-2',
        itemCount: 1,
      })
      expect(store.rootFolderId).toBe(2)
      expect(Object.keys(store.items)).toEqual(['/srv/2/B.mp3'])
      expect(store.scanStatus).toBe('done')
      expect(JSON.parse(localStorage.getItem('listenarr-import-matches-2') ?? '{}')).toHaveProperty(
        ['/srv/2/B.mp3'],
      )
    })

    it('keeps running while another folder is shown, and writes its results to its own folder only', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      getUnmatchedResults.mockResolvedValue(running('job-1'))
      await store.triggerScan(1)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))

      getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/2/B.mp3')] })
      await store.initFromRootFolder(2)
      expect(store.scanTaskActive).toBe(true)
      expect(store.scanStatus).toBe('done')

      getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))
      await unmatchedScanHandler?.({ jobExternalId: 'job-1' })
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))

      expect(store.scanTask).toMatchObject({ rootFolderId: 1, itemCount: 1 })
      expect(Object.keys(store.items)).toEqual(['/srv/2/B.mp3'])
      expect(localStorage.getItem('listenarr-import-matches-1')).toBeNull()
    })

    it('shows its results when its folder is shown again before it ends, over a slower load', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      getUnmatchedResults.mockResolvedValue(running('job-1'))
      await store.triggerScan(1)
      getSavedUnmatchedFiles.mockResolvedValue({ items: [] })
      await store.initFromRootFolder(2)
      const slowLoad = deferred<{ items: ReturnType<typeof unmatchedFile>[] }>()
      getSavedUnmatchedFiles.mockReturnValue(slowLoad.promise)
      const load = store.initFromRootFolder(1)
      expect(store.scanStatus).toBe('scanning')

      getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3', '/srv/1/A2.mp3'))
      await unmatchedScanHandler?.({ jobExternalId: 'job-1' })
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      slowLoad.resolve({ items: [unmatchedFile('/srv/1/Old.mp3')] })
      await load

      expect(Object.keys(store.items)).toEqual(['/srv/1/A.mp3', '/srv/1/A2.mp3'])
      expect(store.lastScannedAt).toBe('2026-10-21T10:42:00Z')
    })

    it('cancels the scan on the server, says so instead of the previous results, and ignores a late result', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      getUnmatchedResults.mockResolvedValue(running('job-1'))
      await store.triggerScan(1)
      const handler = unmatchedScanHandler
      getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/Saved.mp3')] })

      await store.cancelScan()

      expect(cancelUnmatchedScan).toHaveBeenCalledWith('job-1')
      expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
      expect(Object.keys(store.items)).toEqual([])
      expect(unmatchedScanHandler).toBeNull()
      getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))
      await handler?.({ jobExternalId: 'job-1' })
      await flushPromises()
      expect(store.scanTask?.status).toBe('canceled')
      expect(Object.keys(store.items)).toEqual([])
    })

    it('does not reload the folder when a new scan started while the cancel was on its way', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      getUnmatchedResults.mockResolvedValue(running('job-1'))
      await store.triggerScan(1)
      const cancel = deferred<{ status: string }>()
      cancelUnmatchedScan.mockReturnValue(cancel.promise)

      const canceling = store.cancelScan()
      nextJobExternalIds('job-2')
      await store.triggerScan(1)
      getSavedUnmatchedFiles.mockClear()
      cancel.resolve({ status: 'Canceled' })
      await canceling

      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'running' })
    })

    describe('when the server had already ended the scan it is asked to cancel', () => {
      async function cancelAScanTheServerEnded(serverStatus: string, results: unknown) {
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(running('job-1'))
        await store.triggerScan(1)
        cancelUnmatchedScan.mockResolvedValue({ jobExternalId: 'job-1', status: serverStatus })
        getUnmatchedResults.mockResolvedValue(results)

        await store.cancelScan()
        return store
      }

      it('shows its results when it had finished', async () => {
        const store = await cancelAScanTheServerEnded(
          'Completed',
          completed('job-1', '/srv/1/A.mp3'),
        )

        expect(store.scanTask).toMatchObject({
          status: 'done',
          itemCount: 1,
          error: null,
          errorReason: null,
        })
        expect(Object.keys(store.items)).toEqual(['/srv/1/A.mp3'])
      })

      // Its rows can't be built from the server's answer: it ends failed, as a followed scan does
      it('ends failed when the results of a scan it had finished cannot be read', async () => {
        const store = await cancelAScanTheServerEnded('Completed', {
          jobExternalId: 'job-1',
          status: 'Completed',
          items: [null],
        })

        expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'scan-failed' })
      })

      it('says why when it had failed', async () => {
        const store = await cancelAScanTheServerEnded('Failed', {
          jobExternalId: 'job-1',
          status: 'Failed',
          error: 'The unmatched scan failed. Review the server logs for details.',
          errorReason: 'folder-changed',
          items: [],
        })

        expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'folder-changed' })
      })

      it('keeps it canceled, its cancel unconfirmed, when the server cannot be reached', async () => {
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(running('job-1'))
        await store.triggerScan(1)
        cancelUnmatchedScan.mockRejectedValue(new Error('Network error'))

        await store.cancelScan()

        expect(store.scanTask).toMatchObject({ status: 'canceled', cancelUnconfirmed: true })
      })

      // Saved before the request goes out: a tab closed while it is on its way leaves it to be sent
      // again by the next page
      it('saves the cancel as unconfirmed before its request goes out', async () => {
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(running('job-1'))
        await store.triggerScan(1)
        const cancel = deferred<{ status: string }>()
        cancelUnmatchedScan.mockReturnValueOnce(cancel.promise)

        const canceling = store.cancelScan()
        await vi.waitFor(() => expect(cancelUnmatchedScan).toHaveBeenCalledOnce())

        expect(
          JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? '{}'),
        ).toMatchObject({ status: 'canceled', cancelUnconfirmed: true })
        cancel.resolve({ status: 'Canceled' })
        await canceling
        expect(store.scanTask?.cancelUnconfirmed).toBeFalsy()
      })

      // Refused (signed out, forbidden, a server error): the server never recorded it, so it stays
      // unconfirmed. Sending it again at once would only be refused again: it goes at the next check
      // (a page opened, a reconnection, the sign-in)
      it.each([401, 403, 500])(
        'keeps a cancel the server refused (%s) unconfirmed, and sends it at the next check',
        async (refusal) => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
          })
          const store = await newStore()
          nextJobExternalIds('job-1')
          getUnmatchedResults.mockResolvedValue(running('job-1'))
          await store.triggerScan(1)
          cancelUnmatchedScan.mockRejectedValueOnce(
            Object.assign(new Error('Refused'), { status: refusal }),
          )

          await store.cancelScan()
          await vi.advanceTimersByTimeAsync(120_000)
          expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
          expect(store.scanTask).toMatchObject({ status: 'canceled', cancelUnconfirmed: true })

          store.checkScanResults()
          await vi.advanceTimersByTimeAsync(0)
          expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
          expect(store.scanTask?.cancelUnconfirmed).toBeFalsy()
        },
      )

      // The server busy or unreachable: sent again, less and less often, until it answers
      it.each([408, 429, 502, 503, 504])(
        'sends a cancel that got a %s again, waiting longer each time',
        async (busy) => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
          })
          const store = await newStore()
          nextJobExternalIds('job-1')
          getUnmatchedResults.mockResolvedValue(running('job-1'))
          await store.triggerScan(1)
          cancelUnmatchedScan.mockRejectedValue(Object.assign(new Error('Busy'), { status: busy }))

          await store.cancelScan()
          await vi.advanceTimersByTimeAsync(5_000)
          expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
          await vi.advanceTimersByTimeAsync(9_000)
          expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
          await vi.advanceTimersByTimeAsync(1_000)
          expect(cancelUnmatchedScan).toHaveBeenCalledTimes(3)
          await vi.advanceTimersByTimeAsync(30_000)
          expect(cancelUnmatchedScan).toHaveBeenCalledTimes(4)
          expect(store.scanTask?.cancelUnconfirmed).toBe(true)
        },
      )

      // A refusal is an answer: the next wait after it starts again from the shortest one
      it('waits the shortest time again after a refusal', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(running('job-1'))
        await store.triggerScan(1)
        const busy = () => Object.assign(new Error('Busy'), { status: 503 })
        cancelUnmatchedScan
          .mockRejectedValueOnce(busy())
          .mockRejectedValueOnce(busy())
          .mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }))
          .mockRejectedValueOnce(busy())
        await store.cancelScan()
        await vi.advanceTimersByTimeAsync(5_000)
        await vi.advanceTimersByTimeAsync(10_000)
        // Busy twice, then refused: no timer left
        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(3)

        // The next check sends it, it gets no answer: 5 s again, not 30
        store.checkScanResults()
        await vi.advanceTimersByTimeAsync(0)
        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(4)
        await vi.advanceTimersByTimeAsync(5_000)

        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(5)
      })

      // A refused cancel waits for a reason to try again: a reconnection, or the tab shown again
      it.each(['a reconnection', 'the tab shown again'])(
        'sends a refused cancel again on %s',
        async (reason) => {
          const store = await newStore()
          nextJobExternalIds('job-1')
          getUnmatchedResults.mockResolvedValue(running('job-1'))
          await store.triggerScan(1)
          cancelUnmatchedScan.mockRejectedValueOnce(
            Object.assign(new Error('Unauthorized'), { status: 401 }),
          )
          await store.cancelScan()
          expect(store.scanTask?.cancelUnconfirmed).toBe(true)

          if (reason === 'a reconnection') {
            signalR.isConnected = false
            for (const handler of [...signalR.disconnected]) handler()
            signalR.isConnected = true
            for (const handler of [...signalR.connected]) handler()
          } else document.dispatchEvent(new Event('visibilitychange'))

          await vi.waitFor(() => expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2))
          await vi.waitFor(() => expect(store.scanTask?.cancelUnconfirmed).toBeFalsy())
        },
      )

      // An error of the page's own (an answer it can't read) is no reason to send it again
      it('does not send a cancel again after an error of its own', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(running('job-1'))
        await store.triggerScan(1)
        cancelUnmatchedScan.mockRejectedValue(new TypeError('Cannot read properties of null'))

        await store.cancelScan()
        await vi.advanceTimersByTimeAsync(120_000)

        expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
      })

      // A hidden tab sends nothing; shown again, it sends what is still unconfirmed
      it('holds the resend while the tab is hidden, and sends it once shown', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(running('job-1'))
        await store.triggerScan(1)
        cancelUnmatchedScan.mockRejectedValueOnce(new Error('Network error'))
        await store.cancelScan()
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        try {
          await vi.advanceTimersByTimeAsync(120_000)
          expect(cancelUnmatchedScan).toHaveBeenCalledOnce()

          hidden.mockReturnValue(false)
          document.dispatchEvent(new Event('visibilitychange'))
          await vi.advanceTimersByTimeAsync(0)
        } finally {
          hidden.mockRestore()
        }

        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
        expect(store.scanTask?.cancelUnconfirmed).toBeFalsy()
      })

      it('sends a cancel that got no answer again in a few seconds, until the server answers it', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(running('job-1'))
        await store.triggerScan(1)
        cancelUnmatchedScan.mockRejectedValueOnce(
          Object.assign(new Error('Bad gateway'), { status: 502 }),
        )
        await store.cancelScan()

        await vi.advanceTimersByTimeAsync(5_000)

        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
        expect(store.scanTask).toMatchObject({ status: 'canceled' })
        expect(store.scanTask?.cancelUnconfirmed).toBeFalsy()
      })

      it('sends a cancel left unconfirmed by an earlier page when the scans are restored', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            jobExternalId: 'job-1',
            rootFolderId: 1,
            folderName: 'Folder 1',
            status: 'canceled',
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            error: null,
            errorReason: 'canceled-here',
            itemCount: null,
            cancelUnconfirmed: true,
          }),
        )
        const store = await newStore()

        store.checkScanResults()

        await vi.waitFor(() => expect(store.scanTask?.cancelUnconfirmed).toBeFalsy())
        expect(cancelUnmatchedScan).toHaveBeenCalledWith('job-1')
      })
    })

    describe('the job external id, made by the page, names the job for good', () => {
      it('is saved before the start is sent, and names the job from then on', async () => {
        const store = await newStore()
        let savedWhenSent: { jobExternalId?: string; status?: string } | null = null
        scanUnmatchedFiles.mockImplementation((_rootFolderId: number, jobExternalId: string) => {
          savedWhenSent = JSON.parse(
            localStorage.getItem('listenarr.libraryImport.scanTask') ?? 'null',
          )
          return Promise.resolve({ jobExternalId })
        })
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )

        await store.triggerScan(1)

        expect(scanUnmatchedFiles).toHaveBeenCalledExactlyOnceWith(1, 'job-1')
        expect(savedWhenSent).toMatchObject({ jobExternalId: 'job-1', status: 'starting' })
        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
        await vi.waitFor(() => expect(getUnmatchedResults).toHaveBeenCalledWith('job-1'))
      })

      describe('a start that gets no answer at all (the network)', () => {
        const networkError = () => new Error('Network error')
        beforeEach(() => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
          })
        })

        it('stays starting, and is followed once the server says it got it', async () => {
          const store = await newStore()
          scanUnmatchedFiles.mockRejectedValueOnce(networkError())
          getUnmatchedScanStatus.mockResolvedValue({ jobExternalId: 'job-1', status: 'Processing' })
          getUnmatchedResults.mockImplementation((jobExternalId: string) =>
            Promise.resolve(completed(jobExternalId, '/srv/1/A.mp3')),
          )

          await store.triggerScan(1)
          expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'starting' })

          await vi.advanceTimersByTimeAsync(5_000)

          expect(getUnmatchedScanStatus).toHaveBeenCalledWith('job-1')
          expect(getUnmatchedResults).toHaveBeenCalledWith('job-1')
          expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'done' })
          expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
        })

        it('is sent again under the same UUID when the server never got it', async () => {
          const store = await newStore()
          scanUnmatchedFiles.mockRejectedValueOnce(networkError())
          getUnmatchedScanStatus.mockRejectedValue(
            Object.assign(new Error('Not found'), { status: 404 }),
          )

          await store.triggerScan(1)
          getUnmatchedResults.mockResolvedValue(running('job-1'))
          await vi.advanceTimersByTimeAsync(5_000)

          expect(scanUnmatchedFiles).toHaveBeenCalledTimes(2)
          expect(scanUnmatchedFiles).toHaveBeenLastCalledWith(1, 'job-1')
          expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
        })

        it('keeps asking while the network fails, and stops once the scan is canceled', async () => {
          const store = await newStore()
          scanUnmatchedFiles.mockRejectedValue(networkError())
          getUnmatchedScanStatus.mockRejectedValue(networkError())
          cancelUnmatchedScan.mockRejectedValue(networkError())

          await store.triggerScan(1)
          await vi.advanceTimersByTimeAsync(15_000)
          expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(3)
          expect(store.scanTask?.status).toBe('starting')

          await store.cancelScan()
          await vi.advanceTimersByTimeAsync(15_000)
          expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(3)
        })

        it.each([502, 504, 408])(
          'treats a %s (the answer lost on the way) like no answer',
          async (status) => {
            const store = await newStore()
            scanUnmatchedFiles.mockRejectedValueOnce(
              Object.assign(new Error('Gateway'), { status }),
            )
            getUnmatchedScanStatus.mockResolvedValue({
              jobExternalId: 'job-1',
              status: 'Processing',
            })
            getUnmatchedResults.mockImplementation((jobExternalId: string) =>
              Promise.resolve(running(jobExternalId)),
            )

            await store.triggerScan(1)
            expect(store.scanTask?.status).toBe('starting')
            await vi.advanceTimersByTimeAsync(5_000)

            expect(store.scanTask?.status).toBe('running')
          },
        )

        it('asks again in a few seconds when the check of a starting scan fails, whatever the error', async () => {
          const store = await newStore()
          scanUnmatchedFiles.mockRejectedValueOnce(networkError())
          getUnmatchedScanStatus
            .mockRejectedValueOnce(Object.assign(new Error('Unavailable'), { status: 503 }))
            .mockResolvedValue({ jobExternalId: 'job-1', status: 'Processing' })
          getUnmatchedResults.mockImplementation((jobExternalId: string) =>
            Promise.resolve(running(jobExternalId)),
          )

          await store.triggerScan(1)
          await vi.advanceTimersByTimeAsync(5_000)
          expect(store.scanTask?.status).toBe('starting')
          await vi.advanceTimersByTimeAsync(5_000)

          expect(store.scanTask?.status).toBe('running')
        })

        // Too old to be sent again, it is still asked about: once the server answers, it is followed,
        // or ends interrupted when the server never got it; never left starting for good
        it('is still asked about once too old to be sent again, and ends interrupted when unknown', async () => {
          const store = await newStore()
          scanUnmatchedFiles.mockRejectedValue(networkError())
          getUnmatchedScanStatus.mockRejectedValue(networkError())

          await store.triggerScan(1)
          await vi.advanceTimersByTimeAsync(11 * 60_000)
          const asked = getUnmatchedScanStatus.mock.calls.length
          getUnmatchedScanStatus.mockRejectedValue(
            Object.assign(new Error('Not found'), { status: HTTP_NOT_FOUND }),
          )
          await vi.advanceTimersByTimeAsync(60_000)

          expect(getUnmatchedScanStatus.mock.calls.length).toBeGreaterThan(asked)
          expect(store.scanTask).toMatchObject({
            status: 'failed',
            errorReason: 'start-interrupted',
          })
          expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
        })
      })
    })

    // A second start (another folder) arriving while the first waits for its cancel: the first
    // gives way, and no scan is left starting forever in the history
    it('starts one scan when two Scans of two folders overlap', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string }>()
      scanUnmatchedFiles.mockReturnValueOnce(start.promise)
      getUnmatchedResults.mockImplementation((jobExternalId: string) =>
        Promise.resolve(running(jobExternalId)),
      )

      const first = store.triggerScan(2)
      await store.triggerScan(3)
      start.resolve({ jobExternalId: 'job-1' })
      await first

      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(store.scanTask).toMatchObject({ rootFolderId: 2, status: 'running' })
      expect(store.scanHistory.filter((task) => task.status === 'starting')).toEqual([])
    })

    // A scan whose cancel the server has not confirmed is kept: erased, the cancel would never be
    // sent again
    it('erases a canceled scan only once the server confirmed its cancel', async () => {
      const store = await newStore()
      getUnmatchedResults.mockResolvedValueOnce(running('job-1'))
      await store.triggerScan(1)
      const cancel = deferred<{ status: string }>()
      cancelUnmatchedScan.mockReturnValueOnce(cancel.promise)

      const canceling = store.cancelScan()
      await store.deleteScans(['job-1'])
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'canceled' })

      cancel.resolve({ status: 'Canceled' })
      await canceling
      await store.deleteScans(['job-1'])
      expect(store.scanTask).toBeNull()
    })

    // The cancel sent at once was answered: nothing left to send when the start is answered
    it('sends the cancel of a scan canceled while starting once when the server answered it', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string }>()
      scanUnmatchedFiles.mockReturnValue(start.promise)

      const scan = store.triggerScan(1)
      await store.cancelScan()
      start.resolve({ jobExternalId: 'job-1' })
      await scan
      await flushPromises()

      expect(cancelUnmatchedScan).toHaveBeenCalledTimes(1)
    })

    // The server keeps a cancel that arrives before its start, and refuses that start: the cancel is
    // final however the two requests arrive, and Scan is free at once
    it('cancels a scan whose start is on its way, and frees Scan at once', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string }>()
      scanUnmatchedFiles.mockReturnValueOnce(start.promise)

      const scan = store.triggerScan(1)
      await store.cancelScan()

      expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
      expect(store.scanTask?.cancelUnconfirmed).toBeFalsy()
      expect(store.scanTaskActive).toBe(false)
      start.resolve({ jobExternalId: 'job-1' })
      await scan
      await flushPromises()
      expect(store.scanTask?.status).toBe('canceled')
      expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
      expect(getUnmatchedResults).not.toHaveBeenCalled()
    })

    // The server got the cancel first: it refuses the start, which confirms the cancel
    it('takes a start refused because its scan was canceled first as the cancel confirmed', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string }>()
      scanUnmatchedFiles.mockReturnValueOnce(start.promise)
      cancelUnmatchedScan.mockRejectedValueOnce(new Error('Network error'))

      const scan = store.triggerScan(1)
      await store.cancelScan()
      expect(store.scanTask?.cancelUnconfirmed).toBe(true)
      start.reject(
        Object.assign(new Error('API error: 409'), {
          status: 409,
          body: JSON.stringify({
            code: 'unmatched_scan_job_canceled',
            message: 'This scan was canceled before it started',
          }),
        }),
      )
      await scan

      expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
      expect(store.scanTask?.cancelUnconfirmed).toBeFalsy()
    })

    // Canceled while its start got no answer: the start is asked about, or sent again, no more
    it('stops asking about the start of a scan once it is canceled', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(new Error('Network error'))

      await store.triggerScan(1)
      await store.cancelScan()
      await vi.advanceTimersByTimeAsync(30_000)

      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    // Every tab of the browser shares the scans (localStorage): a tab hears another one's changes
    // through the browser's storage event, which a test sends by hand
    describe('shared by every tab of the browser', () => {
      async function twoTabs() {
        const { useLibraryImportStore } = await import('@/stores/libraryImport')
        const firstTab = useLibraryImportStore(createPinia())
        const secondTab = useLibraryImportStore(createPinia())
        // Each tab's app checks the scans at its start, and listens from then on
        firstTab.checkScanResults()
        secondTab.checkScanResults()
        return { firstTab, secondTab }
      }
      const otherTabSaved = () =>
        window.dispatchEvent(
          new StorageEvent('storage', { key: 'listenarr.libraryImport.scanTask' }),
        )
      const tabs: Array<{ $dispose(): void }> = []
      afterEach(() => {
        for (const tab of tabs.splice(0)) tab.$dispose()
      })

      it('shows in a tab the scan another tab started, and follows it', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )

        await firstTab.triggerScan(1)
        otherTabSaved()

        expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
        // Followed there too: asked about by both tabs
        await vi.waitFor(() =>
          expect(
            getUnmatchedResults.mock.calls.filter(([id]) => id === 'job-1').length,
          ).toBeGreaterThanOrEqual(2),
        )
      })

      it('keeps the scan another tab started when a tab shown again marks its own old scan gone', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            jobExternalId: 'earlier',
            rootFolderId: 1,
            folderName: 'Folder 1',
            status: 'done',
            startedAt: new Date(Date.now() - 120_000).toISOString(),
            finishedAt: new Date(Date.now() - 60_000).toISOString(),
            error: null,
            itemCount: 2,
            resultsExpireAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        )
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        // The first tab is hidden: it hears nothing of the second tab's scan
        await secondTab.triggerScan(2)

        vi.setSystemTime(Date.now() + 120_000)
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(0)

        expect(JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask')!)).toMatchObject(
          { jobExternalId: 'job-1', status: 'running' },
        )
        expect(firstTab.scanTask).toMatchObject({ jobExternalId: 'job-1' })
        expect(firstTab.scanHistory[0]).toMatchObject({
          jobExternalId: 'earlier',
          resultsGone: true,
        })
      })

      it('picks up a scan another tab left starting (closed while its start was on its way)', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(secondTab)
        scanUnmatchedFiles.mockReturnValueOnce(new Promise(() => undefined))
        void firstTab.triggerScan(1)
        await vi.advanceTimersByTimeAsync(0)
        firstTab.$dispose()
        otherTabSaved()
        expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'starting' })
        getUnmatchedScanStatus.mockResolvedValue({ status: 'Processing' })
        getUnmatchedResults.mockResolvedValue(running('job-1'))

        await vi.advanceTimersByTimeAsync(5_000)

        expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
      })

      it('follows a scan once when its start is answered in another tab while this tab asks about it', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            jobExternalId: 'job-s',
            rootFolderId: 1,
            folderName: 'Folder 1',
            status: 'starting',
            startedAt: new Date().toISOString(),
            finishedAt: null,
            error: null,
            itemCount: null,
          }),
        )
        const status = deferred<{ status: string }>()
        getUnmatchedScanStatus.mockReturnValue(status.promise)
        getUnmatchedResults.mockResolvedValue(running('job-s'))
        const { useLibraryImportStore } = await import('@/stores/libraryImport')
        const tab = useLibraryImportStore(createPinia())
        tabs.push(tab)
        tab.checkScanResults()
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            ...JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask')!),
            status: 'running',
          }),
        )
        otherTabSaved()

        status.resolve({ status: 'Processing' })
        await flushPromises()

        expect(tab.scanTask?.status).toBe('running')
        // The store's own listener, and one follower
        expect(signalR.scanComplete.size).toBe(2)
      })

      it('sends no start from a tab on the folder another tab scans, and follows that scan', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await firstTab.triggerScan(1)

        // No storage event yet: the click reads the shared scans first
        await secondTab.triggerScan(1)

        expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
        expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', rootFolderId: 1 })
      })

      // One click goes first: the second one sees its scan, starting, and follows it
      it('starts one scan when two tabs click Scan on a folder at once', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        const start = deferred<{ jobExternalId: string }>()
        scanUnmatchedFiles.mockReturnValue(start.promise)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )

        const firstClick = firstTab.triggerScan(1)
        const secondClick = secondTab.triggerScan(1)
        start.resolve({ jobExternalId: 'job-1' })
        await Promise.all([firstClick, secondClick])

        expect(scanUnmatchedFiles).toHaveBeenCalledExactlyOnceWith(1, 'job-1')
        expect(secondTab.scanTask?.jobExternalId).toBe('job-1')
      })

      // One scan at a time for the whole browser: another tab's Scan of another folder starts
      // nothing while this scan runs
      it('starts no scan of another folder in a tab while another tab scans', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await firstTab.triggerScan(1)

        await secondTab.triggerScan(2)

        expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
        expect(cancelUnmatchedScan).not.toHaveBeenCalled()
      })

      // The other tab cancels while this tab's start is on its way: the answer does not bring the
      // scan back to running
      it('keeps a scan another tab canceled while this tab started it', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        const start = deferred<{ jobExternalId: string }>()
        scanUnmatchedFiles.mockReturnValue(start.promise)

        const firstClick = firstTab.triggerScan(1)
        await secondTab.cancelScan()
        otherTabSaved()
        start.resolve({ jobExternalId: 'job-1' })
        await firstClick
        await flushPromises()

        expect(firstTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'canceled' })
        expect(JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask')!)).toMatchObject(
          {
            status: 'canceled',
          },
        )
        // Its cancel, confirmed, is final: nothing more to send
        expect(cancelUnmatchedScan).toHaveBeenCalledExactlyOnceWith('job-1')
      })

      // A tab hears the scan end before it hears the other tab canceled it: this browser canceled it
      it('says a scan another tab of this browser canceled was canceled here', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await firstTab.triggerScan(1)
        otherTabSaved()

        await secondTab.cancelScan()
        // No storage event yet in the first tab: its follower hears the end first
        getUnmatchedResults.mockResolvedValue({
          jobExternalId: 'job-1',
          status: 'Canceled',
          items: [],
        })
        for (const handler of [...signalR.scanComplete]) await handler({ jobExternalId: 'job-1' })

        await vi.waitFor(() => expect(firstTab.scanTask?.status).toBe('canceled'))
        expect(firstTab.scanTask?.errorReason).toBe('canceled-here')
      })

      it('ends in a tab the scan another tab canceled, without canceling it again', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await firstTab.triggerScan(1)
        otherTabSaved()

        await firstTab.cancelScan()
        otherTabSaved()

        // Canceled in this browser: by the user here, whichever tab
        expect(secondTab.scanTask).toMatchObject({
          jobExternalId: 'job-1',
          status: 'canceled',
          errorReason: 'canceled-here',
        })
        expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
      })

      it('shows in a tab the scan another tab saw end, with its results', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await firstTab.triggerScan(1)
        otherTabSaved()
        await secondTab.initFromRootFolder(1)
        getSavedUnmatchedFiles.mockResolvedValue({
          items: [unmatchedFile('/srv/1/A.mp3')],
          lastScannedAt: '2026-10-21T10:42:00Z',
        })

        // What the first tab saved when the scan ended there
        const runningScan = JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask')!)
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            ...runningScan,
            status: 'done',
            finishedAt: '2026-10-21T10:42:00Z',
            itemCount: 1,
          }),
        )
        otherTabSaved()

        expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'done' })
        await vi.waitFor(() => expect(Object.keys(secondTab.items)).toEqual(['/srv/1/A.mp3']))
      })

      // This tab missed the steps in between (it was hidden): it sees another scan of its folder
      // already done, and shows its results
      it('loads the results of a scan of its folder another tab started and finished meanwhile', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(completed(jobExternalId, `/srv/1/${jobExternalId}.mp3`)),
        )
        await firstTab.triggerScan(1)
        otherTabSaved()
        await vi.waitFor(() => expect(secondTab.scanTask?.status).toBe('done'))
        await secondTab.initFromRootFolder(1)

        // A second scan of folder 1 runs and ends in the first tab, the second tab hearing none of it
        await firstTab.triggerScan(1)
        await vi.waitFor(() => expect(firstTab.scanTask?.status).toBe('done'))
        getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/job-2.mp3')] })
        otherTabSaved()

        expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'done' })
        await vi.waitFor(() => expect(Object.keys(secondTab.items)).toEqual(['/srv/1/job-2.mp3']))
      })

      // A cancel the server answers "it had completed": the scan turns done in the tab that canceled
      // it, and every other tab showing its folder loads its results too
      it('loads the results in a tab that saw the scan canceled when the server says it completed', async () => {
        const { firstTab, secondTab } = await twoTabs()
        tabs.push(firstTab, secondTab)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await secondTab.initFromRootFolder(1)
        await firstTab.triggerScan(1)
        otherTabSaved()
        const cancel = deferred<{ status: string }>()
        cancelUnmatchedScan.mockReturnValueOnce(cancel.promise)
        const canceling = firstTab.cancelScan()
        otherTabSaved()
        expect(secondTab.scanTask?.status).toBe('canceled')

        getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))
        getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/A.mp3')] })
        cancel.resolve({ status: 'Completed' })
        await canceling
        otherTabSaved()

        expect(secondTab.scanTask?.status).toBe('done')
        await vi.waitFor(() => expect(Object.keys(secondTab.items)).toEqual(['/srv/1/A.mp3']))
      })

      // The browser restarted: the scans come back from localStorage, sessionStorage being empty
      it('brings the scans back after a browser restart', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanHistory',
          JSON.stringify([
            {
              jobExternalId: 'yesterday',
              rootFolderId: 1,
              folderName: 'Folder 1',
              status: 'done',
              startedAt: '2026-10-20T10:40:00Z',
              finishedAt: '2026-10-20T10:42:00Z',
              error: null,
              itemCount: 2,
              resultsExpireAt: '2026-10-20T11:42:00Z',
            },
          ]),
        )
        const store = await newStore()

        store.checkScanResults()

        // Its results expired long ago: stale, without asking the server
        expect(store.scanHistory[0]).toMatchObject({
          jobExternalId: 'yesterday',
          resultsGone: true,
        })
        expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      })
    })

    // A start of a folder another tab or browser is already scanning joins that scan: the server
    // answers with its id, which the page follows from then on
    describe('a start joining a scan of the folder already running', () => {
      const joinedBy = (jobExternalId: string) => async () => ({ jobExternalId })

      it('follows the scan it joined, under that scan id, marked joined', async () => {
        const store = await newStore()
        scanUnmatchedFiles.mockImplementationOnce(joinedBy('other-job'))
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )

        await store.triggerScan(1)

        expect(store.scanTask).toMatchObject({
          jobExternalId: 'other-job',
          rootFolderId: 1,
          status: 'running',
          joined: true,
        })
        expect([store.scanTask, ...store.scanHistory].map((task) => task!.jobExternalId)).toEqual([
          'other-job',
        ])
        await vi.waitFor(() => expect(getUnmatchedResults).toHaveBeenCalledWith('other-job'))
      })

      it('shows the result of the scan it joined', async () => {
        const store = await newStore()
        scanUnmatchedFiles.mockImplementationOnce(joinedBy('other-job'))
        getUnmatchedResults.mockResolvedValue(completed('other-job', '/srv/1/A.mp3'))

        await store.triggerScan(1)

        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        expect(Object.keys(store.items)).toEqual(['/srv/1/A.mp3'])
      })

      // Its cancel failed earlier and it ran on: joined again, it is the current scan, listed once
      it('never lists twice a joined scan the session already holds', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanHistory',
          JSON.stringify([
            {
              jobExternalId: 'other-job',
              rootFolderId: 1,
              folderName: 'Folder 1',
              status: 'canceled',
              startedAt: '2026-10-21T10:30:00Z',
              finishedAt: '2026-10-21T10:31:00Z',
              error: null,
              itemCount: null,
            },
          ]),
        )
        const store = await newStore()
        scanUnmatchedFiles.mockImplementationOnce(joinedBy('other-job'))
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )

        await store.triggerScan(1)

        expect(store.scanTask).toMatchObject({ jobExternalId: 'other-job', status: 'running' })
        expect(store.scanHistory.some((task) => task.jobExternalId === 'other-job')).toBe(false)
        // Saved so, for every tab: read back, it is still listed once
        expect(
          JSON.parse(localStorage.getItem('listenarr.libraryImport.scanHistory') ?? '[]').some(
            (task: { jobExternalId: string }) => task.jobExternalId === 'other-job',
          ),
        ).toBe(false)
        store.checkScanResults()
        expect(store.scanHistory.some((task) => task.jobExternalId === 'other-job')).toBe(false)
      })

      // Answered (it joined a scan): the earlier scans of its folder are replaced, as for its own
      it('makes the earlier scans of its folder stale once it joined', async () => {
        const store = await newStore()
        getUnmatchedResults.mockResolvedValueOnce(completed('job-1', '/srv/1/A.mp3'))
        await store.triggerScan(1)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        scanUnmatchedFiles.mockImplementationOnce(joinedBy('other-job'))
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )

        await store.triggerScan(1)

        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1', stale: true })
      })

      // Canceled before the answer said it joined another browser's scan: that scan is not this
      // page's to cancel without asking, and its own start never made a job
      it('does not cancel the scan it joined when its start was canceled meanwhile', async () => {
        const store = await newStore()
        const start = deferred<{ jobExternalId: string }>()
        scanUnmatchedFiles.mockReturnValue(start.promise)

        const scan = store.triggerScan(1)
        await store.cancelScan()
        start.resolve({ jobExternalId: 'other-job' })
        await scan
        await flushPromises()

        expect(cancelUnmatchedScan).not.toHaveBeenCalledWith('other-job')
        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'canceled' })
        expect(store.scanHistory.some((task) => task.jobExternalId === 'other-job')).toBe(false)
      })

      it('adopts the scan a start sent again after a reload joined', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            jobExternalId: 'uuid-picked',
            rootFolderId: 1,
            folderName: 'Folder 1',
            status: 'starting',
            startedAt: new Date().toISOString(),
            finishedAt: null,
            error: null,
            itemCount: null,
          }),
        )
        getUnmatchedScanStatus.mockRejectedValue(
          Object.assign(new Error('Not found'), { status: HTTP_NOT_FOUND }),
        )
        scanUnmatchedFiles.mockImplementationOnce(joinedBy('other-job'))
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        const store = await newStore()

        store.checkScanResults()

        await vi.waitFor(() =>
          expect(store.scanTask).toMatchObject({ jobExternalId: 'other-job', joined: true }),
        )
      })
    })

    // A canceled scan says so, like a failure, and who canceled it: this browser, or another one
    describe('a canceled scan', () => {
      it('ends canceled here, without bringing back the previous results', async () => {
        const store = await newStore()
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await store.triggerScan(1)
        getSavedUnmatchedFiles.mockClear()

        await store.cancelScan()

        expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
        expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
      })

      // The server reports it canceled, and this browser did not cancel it: the browser that
      // started it, or one that joined it
      it.each([
        ['started here', (jobExternalId: string) => ({ jobExternalId })],
        ['joined here', () => ({ jobExternalId: 'other-job' })],
      ])('ends canceled from another browser when %s', async (_, startAnswer) => {
        const store = await newStore()
        scanUnmatchedFiles.mockImplementationOnce(async (_folder: number, jobExternalId: string) =>
          startAnswer(jobExternalId),
        )
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await store.triggerScan(1)
        const followed = store.scanTask!.jobExternalId
        await vi.waitFor(() => expect(getUnmatchedResults).toHaveBeenCalledWith(followed))

        getUnmatchedResults.mockResolvedValue({
          jobExternalId: followed,
          status: 'Canceled',
          items: [],
        })
        await unmatchedScanHandler?.({ jobExternalId: followed })

        await vi.waitFor(() =>
          expect(store.scanTask).toMatchObject({
            status: 'canceled',
            errorReason: 'canceled-elsewhere',
          }),
        )
      })
    })

    // Canceled while starting: the server may never have had it. It replaces the earlier scan of
    // its folder only once the server confirms the cancel
    describe('a scan canceled before its start was answered', () => {
      const saveCanceledWhileStarting = (startedAgo: number) => {
        localStorage.setItem(
          'listenarr.libraryImport.scanHistory',
          JSON.stringify([
            {
              jobExternalId: 'earlier',
              rootFolderId: 1,
              folderName: 'Folder 1',
              status: 'done',
              startedAt: '2026-10-21T10:00:00Z',
              finishedAt: '2026-10-21T10:02:00Z',
              error: null,
              itemCount: 2,
            },
          ]),
        )
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            jobExternalId: 'canceled-start',
            rootFolderId: 1,
            folderName: 'Folder 1',
            status: 'canceled',
            startedAt: new Date(Date.now() - startedAgo).toISOString(),
            finishedAt: new Date().toISOString(),
            error: null,
            errorReason: 'canceled-here',
            itemCount: null,
            cancelUnconfirmed: true,
          }),
        )
      }

      it('replaces nothing while its cancel is unconfirmed', async () => {
        saveCanceledWhileStarting(0)
        cancelUnmatchedScan.mockReturnValue(new Promise(() => undefined))
        const store = await newStore()

        store.checkScanResults()
        await vi.waitFor(() => expect(cancelUnmatchedScan).toHaveBeenCalledWith('canceled-start'))

        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'earlier' })
        expect(store.scanHistory[0]?.stale).toBeFalsy()
      })

      it('replaces the earlier scan once the server confirms its cancel', async () => {
        saveCanceledWhileStarting(0)
        cancelUnmatchedScan.mockResolvedValue({ status: 'Canceled' })
        const store = await newStore()

        store.checkScanResults()

        await vi.waitFor(() => expect(store.scanTask?.cancelUnconfirmed).toBeFalsy())
        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'earlier', stale: true })
      })
    })

    // A store disposed (the page gone, hot reload) while its start is on its way follows nothing
    it('follows nothing once disposed', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string }>()
      scanUnmatchedFiles.mockReturnValue(start.promise)

      const scan = store.triggerScan(1)
      store.$dispose()
      start.resolve({ jobExternalId: 'job-1' })
      await scan
      await flushPromises()

      expect(getUnmatchedResults).not.toHaveBeenCalled()
    })

    // Whether a Scan started a scan: the page says a scan is already running when it did not
    it('says whether it started a scan', async () => {
      const store = await newStore()
      getUnmatchedResults.mockImplementation((jobExternalId: string) =>
        Promise.resolve(running(jobExternalId)),
      )

      await expect(store.triggerScan(1)).resolves.toBe(true)
      await expect(store.triggerScan(2)).resolves.toBe(false)
    })

    // A cancel asked for one scan (a question left open, a Jobs row) cancels that scan or nothing
    it('cancels nothing when asked to cancel a scan that is no longer the current one', async () => {
      const store = await newStore()
      getUnmatchedResults.mockImplementation((jobExternalId: string) =>
        Promise.resolve(running(jobExternalId)),
      )
      await store.triggerScan(1)

      await store.cancelScan('an-earlier-scan')

      expect(cancelUnmatchedScan).not.toHaveBeenCalled()
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
    })

    // Its rows can't be built from the answer: the scan ends failed, not done without rows
    it('ends a followed scan failed when its rows cannot be read', async () => {
      const store = await newStore()
      getUnmatchedResults.mockResolvedValue({
        jobExternalId: 'job-1',
        status: 'Completed',
        items: [null],
      })

      await store.triggerScan(1)

      await vi.waitFor(() =>
        expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'scan-failed' }),
      )
    })

    // The follower's end waits for the lock: another tab's change heard meanwhile must not start a
    // second follower of the same scan
    it('follows a scan once while its end waits for the lock', async () => {
      const store = await newStore()
      getUnmatchedResults.mockResolvedValue(running('job-1'))
      await store.triggerScan(1)
      const { withScanStateLock } = await import('@/utils/libraryImportScanStorage')
      const held = deferred<void>()
      const holding = withScanStateLock(() => held.promise)
      getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))
      const asked = getUnmatchedResults.mock.calls.length

      for (const handler of [...signalR.scanComplete]) await handler({ jobExternalId: 'job-1' })
      await flushPromises()
      window.dispatchEvent(new StorageEvent('storage', { key: 'listenarr.libraryImport.scanTask' }))
      await flushPromises()
      held.resolve()
      await holding

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      await flushPromises()
      expect(getUnmatchedResults.mock.calls.length - asked).toBe(1)
    })

    it('ends a followed scan failed when its results cannot be read', async () => {
      const store = await newStore()
      getUnmatchedResults.mockResolvedValue({
        jobExternalId: 'job-1',
        status: 'Completed',
        items: undefined,
      })

      await store.triggerScan(1)

      await vi.waitFor(() =>
        expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'scan-failed' }),
      )
    })

    // One scan at a time: a Scan while one runs never starts another, nor cancels it (the page
    // says a scan is already running)
    it('starts no scan of another folder while a scan runs', async () => {
      const store = await newStore()
      getUnmatchedResults.mockImplementation((jobExternalId: string) =>
        Promise.resolve(running(jobExternalId)),
      )
      await store.triggerScan(1)

      await store.triggerScan(2)

      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(cancelUnmatchedScan).not.toHaveBeenCalled()
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
    })

    it('does not start a second scan of the folder already being scanned', async () => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      getUnmatchedResults.mockResolvedValue(running('job-1'))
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
      expect(store.itemList).toEqual([])
    })

    // A failure without a reason (an older server) is reported as scan-failed
    it.each([
      ['folder-changed', 'folder-changed'],
      [undefined, 'scan-failed'],
    ])('reports a failed scan with its reason (%s)', async (errorReason, reported) => {
      const store = await newStore()
      nextJobExternalIds('job-1')
      getUnmatchedResults.mockResolvedValue({
        jobExternalId: 'job-1',
        status: 'Failed',
        error: 'The root folder is unavailable.',
        errorReason,
        items: [],
      })

      await store.triggerScan(1)

      await vi.waitFor(() =>
        expect(store.scanTask).toMatchObject({
          status: 'failed',
          error: 'The root folder is unavailable.',
          errorReason: reported,
        }),
      )
      expect(store.scanStatus).toBe('idle')
    })

    it('names the folder it scans, so the task can be shown on any page', async () => {
      const { useRootFoldersStore } = await import('@/stores/rootFolders')
      useRootFoldersStore().folders = [
        { id: 1, name: 'Audiobooks A', path: '/srv/1' },
        { id: 2, name: '', path: '/srv/2' },
      ] as never
      const store = await newStore()
      nextJobExternalIds('job-1')
      getUnmatchedResults.mockResolvedValue(running('job-1'))

      await store.triggerScan(1)
      expect(store.scanTask?.folderName).toBe('Audiobooks A')
      expect(store.scanTask?.folderPath).toBe('/srv/1')
      expect(
        JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? '{}'),
      ).toMatchObject({ folderName: 'Audiobooks A' })

      await store.cancelScan()
      await store.triggerScan(2)
      expect(store.scanTask?.folderName).toBe('/srv/2')

      await store.cancelScan()
      await store.triggerScan(3)
      expect(store.scanTask?.folderName).toBeNull()
      expect(store.scanTask?.folderPath).toBeNull()
    })

    describe('after a reload', () => {
      const savedTask = (status: string) => ({
        jobExternalId: 'job-1',
        rootFolderId: 1,
        status,
        startedAt: '2026-10-21T10:40:00Z',
        finishedAt: status === 'running' ? null : '2026-10-21T10:42:00Z',
        error: null,
        itemCount: status === 'done' ? 3 : null,
      })

      describe('a scan reloaded while it was starting', () => {
        const starting = (startedAt: string) => ({
          ...savedTask('starting'),
          jobExternalId: 'uuid-picked',
          startedAt,
          finishedAt: null,
        })
        const save = (task: object) =>
          localStorage.setItem('listenarr.libraryImport.scanTask', JSON.stringify(task))
        const notFound = () => Object.assign(new Error('Not found'), { status: 404 })

        it('joins the scan of its folder another browser started meanwhile', async () => {
          save(starting(new Date().toISOString()))
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValue(notFound())
          scanUnmatchedFiles.mockResolvedValueOnce({ jobExternalId: 'other-job' })
          getUnmatchedResults.mockImplementation((jobExternalId: string) =>
            Promise.resolve(running(jobExternalId)),
          )

          store.checkScanResults()

          await vi.waitFor(() =>
            expect(store.scanTask).toMatchObject({ jobExternalId: 'other-job', joined: true }),
          )
        })

        it('is followed when the server got it', async () => {
          save(starting(new Date().toISOString()))
          const store = await newStore()
          getUnmatchedScanStatus.mockResolvedValue({
            jobExternalId: 'uuid-picked',
            status: 'Processing',
          })
          getUnmatchedResults.mockResolvedValue(completed('uuid-picked', '/srv/1/A.mp3'))

          store.checkScanResults()

          await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
          expect(getUnmatchedScanStatus).toHaveBeenCalledWith('uuid-picked')
          expect(getUnmatchedResults).toHaveBeenCalledWith('uuid-picked')
          expect(store.scanTask?.jobExternalId).toBe('uuid-picked')
          expect(scanUnmatchedFiles).not.toHaveBeenCalled()
        })

        it('is sent again under the same UUID when the server never got it', async () => {
          save(starting(new Date(Date.now() - 60_000).toISOString()))
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValue(notFound())
          getUnmatchedResults.mockResolvedValue(completed('uuid-picked', '/srv/1/A.mp3'))

          store.checkScanResults()

          await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
          expect(scanUnmatchedFiles).toHaveBeenCalledExactlyOnceWith(1, 'uuid-picked')
          expect(store.scanTask?.jobExternalId).toBe('uuid-picked')
        })

        it('is interrupted when the server never got it and it started over 10 minutes ago', async () => {
          save(starting(new Date(Date.now() - 11 * 60_000).toISOString()))
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValue(notFound())

          store.checkScanResults()

          await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
          expect(store.scanTask).toMatchObject({ errorReason: 'start-interrupted' })
          expect(scanUnmatchedFiles).not.toHaveBeenCalled()
        })

        it('leaves the earlier scan of its folder current when it is interrupted', async () => {
          localStorage.setItem(
            'listenarr.libraryImport.scanHistory',
            JSON.stringify([{ ...savedTask('done'), jobExternalId: 'earlier' }]),
          )
          save(starting(new Date(Date.now() - 11 * 60_000).toISOString()))
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValue(notFound())

          store.checkScanResults()

          await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
          expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'earlier' })
          expect(store.scanHistory[0]?.stale).toBeFalsy()
        })

        it('stays starting while the server cannot be reached, and is checked again later', async () => {
          save(starting(new Date().toISOString()))
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValueOnce(new Error('Network error'))

          store.checkScanResults()

          await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalledOnce())
          await flushPromises()
          expect(store.scanTask?.status).toBe('starting')
          expect(scanUnmatchedFiles).not.toHaveBeenCalled()

          getUnmatchedScanStatus.mockResolvedValue({
            jobExternalId: 'uuid-picked',
            status: 'Completed',
          })
          getUnmatchedResults.mockResolvedValue(completed('uuid-picked', '/srv/1/A.mp3'))
          store.checkScanResults()

          await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        })

        // The browser lock failed while the page decided: the start is asked about again at the next
        // check, not left marked as on its way for good
        it('asks again about a starting scan whose decision the lock failed', async () => {
          save(starting(new Date().toISOString()))
          getUnmatchedScanStatus.mockResolvedValue({ status: 'Processing' })
          getUnmatchedResults.mockResolvedValue(running('uuid-picked'))
          let lockRequests = 0
          vi.stubGlobal('navigator', {
            ...navigator,
            locks: {
              request: (_name: string, change: () => unknown) =>
                // The second change is the decision about the starting scan
                ++lockRequests === 2
                  ? Promise.reject(new Error('lock lost'))
                  : Promise.resolve().then(change),
            },
          })
          try {
            const store = await newStore()
            store.checkScanResults()
            await vi.waitFor(() => expect(lockRequests).toBeGreaterThanOrEqual(2))
            await flushPromises()
            expect(store.scanTask?.status).toBe('starting')

            store.checkScanResults()

            await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
          } finally {
            vi.unstubAllGlobals()
          }
        })

        it('is canceled on the server when canceled while it is sent again', async () => {
          save(starting(new Date().toISOString()))
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValue(notFound())
          const start = deferred<{ jobExternalId: string }>()
          scanUnmatchedFiles.mockReturnValue(start.promise)

          store.checkScanResults()
          await vi.waitFor(() => expect(scanUnmatchedFiles).toHaveBeenCalled())
          await store.cancelScan()
          start.resolve({ jobExternalId: 'uuid-picked' })
          await flushPromises()

          // Confirmed once: the server keeps it, whichever of the two requests came first
          expect(cancelUnmatchedScan.mock.calls).toEqual([['uuid-picked']])
          expect(store.scanTask?.status).toBe('canceled')
          expect(getUnmatchedResults).not.toHaveBeenCalled()
        })
      })

      // Cleared once the server answered it. With no answer (the network), it stays unconfirmed and
      // is sent again
      it.each([
        ['canceled', () => Promise.resolve({ status: 'Canceled' }), false],
        ['not reached', () => Promise.reject(new Error('Network error')), true],
      ])(
        'sends after a reload the unconfirmed cancel of a scan, and keeps it so unless answered (%s)',
        async (_, cancelAnswer, stillPending) => {
          localStorage.setItem(
            'listenarr.libraryImport.scanTask',
            JSON.stringify({
              ...savedTask('canceled'),
              jobExternalId: 'uuid-picked',
              cancelUnconfirmed: true,
            }),
          )
          cancelUnmatchedScan.mockImplementation(cancelAnswer)
          const store = await newStore()

          store.checkScanResults()

          await vi.waitFor(() =>
            expect(cancelUnmatchedScan).toHaveBeenCalledExactlyOnceWith('uuid-picked'),
          )
          await flushPromises()
          expect(!!store.scanTask?.cancelUnconfirmed).toBe(stillPending)
          expect(store.scanTask?.status).toBe('canceled')
        },
      )

      it('keeps the readable scans of a saved history that holds broken entries', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanHistory',
          JSON.stringify([null, 7, { ...savedTask('done'), jobExternalId: 'kept' }]),
        )
        localStorage.setItem('listenarr.libraryImport.scanTask', '7')
        const store = await newStore()

        store.checkScanResults()

        expect(store.scanHistory.map((task) => task.jobExternalId)).toEqual(['kept'])
        expect(store.scanTask).toBeNull()
      })

      it('follows a scan that was running, and shows how it ended', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify(savedTask('running')),
        )
        const store = await newStore()
        getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))

        store.checkScanResults()

        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        expect(store.scanTask).toMatchObject({ rootFolderId: 1, itemCount: 1 })
        expect(
          JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? '{}'),
        ).toMatchObject({ status: 'done' })
      })

      it('keeps a done scan the server no longer knows, marked as having lost its results', async () => {
        localStorage.setItem('listenarr.libraryImport.scanTask', JSON.stringify(savedTask('done')))
        const store = await newStore()
        getUnmatchedScanStatus.mockRejectedValue(
          Object.assign(new Error('Not found'), { status: 404 }),
        )

        store.checkScanResults()

        await vi.waitFor(() => expect(store.scanTask?.resultsGone).toBe(true))
        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'done' })
        expect(
          JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? '{}'),
        ).toMatchObject({ resultsGone: true })
      })

      describe('kept in step with the server', () => {
        const notFound = () => Object.assign(new Error('Not found'), { status: 404 })
        const ended = (
          jobExternalId: string,
          rootFolderId: number,
          status = 'done',
          extra = {},
        ) => ({
          ...savedTask(status),
          jobExternalId,
          rootFolderId,
          ...extra,
        })
        const saveHistory = (tasks: object[]) =>
          localStorage.setItem('listenarr.libraryImport.scanHistory', JSON.stringify(tasks))
        const reconnect = () => {
          signalR.isConnected = false
          for (const handler of [...signalR.disconnected]) handler()
          signalR.isConnected = true
          for (const handler of [...signalR.connected]) handler()
        }
        const scanEnds = (jobExternalId: string) => {
          for (const handler of [...signalR.scanComplete]) handler({ jobExternalId: jobExternalId })
        }
        const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

        it('a scan that completes here knows when its results expire, without asking', async () => {
          const store = await newStore()
          nextJobExternalIds('job-1')
          getUnmatchedResults.mockResolvedValue({
            ...completed('job-1', '/srv/1/A.mp3'),
            expiresAt: '2026-10-21T11:42:00Z',
          })

          await store.triggerScan(1)
          await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))

          expect(store.scanTask?.resultsExpireAt).toBe('2026-10-21T11:42:00Z')
          expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
        })

        it('marks a scan gone when its results expire, without asking', async () => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
          })
          const expireAt = new Date(Date.now() + 60_000).toISOString()
          saveHistory([ended('job-a', 1, 'done', { resultsExpireAt: expireAt })])
          const store = await newStore()

          store.checkScanResults()
          await vi.advanceTimersByTimeAsync(59_000)
          expect(store.scanHistory[0]?.resultsGone).toBeFalsy()
          // Asked once at the page load; the expiry itself asks nothing
          expect(getUnmatchedScanStatus).toHaveBeenCalledOnce()
          await vi.advanceTimersByTimeAsync(1_000)

          expect(store.scanHistory[0]?.resultsGone).toBe(true)
          expect(getUnmatchedScanStatus).toHaveBeenCalledOnce()
        })

        it('waits for an expiry beyond what a browser timer can hold, without spinning', async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
          saveHistory([
            ended('job-a', 1, 'done', {
              resultsExpireAt: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
            }),
          ])
          // A browser fires a longer delay at once (it overflows), and the timer would spin
          const setTimer = vi.spyOn(globalThis, 'setTimeout')
          const store = await newStore()
          store.checkScanResults()

          await vi.advanceTimersByTimeAsync(60_000)

          const delays = setTimer.mock.calls.map(([, delay]) => delay ?? 0)
          expect(Math.max(...delays)).toBeLessThanOrEqual(2 ** 31 - 1)
          expect(store.scanHistory[0]?.resultsGone).toBeFalsy()
        })

        it('still marks the other scans when one has an unreadable expiry', async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
          saveHistory([
            ended('job-a', 1, 'done', { resultsExpireAt: 'not a date' }),
            ended('job-b', 2, 'done', {
              resultsExpireAt: new Date(Date.now() + 60_000).toISOString(),
            }),
          ])
          const store = await newStore()
          store.checkScanResults()

          await vi.advanceTimersByTimeAsync(60_000)

          expect(store.scanHistory[1]?.resultsGone).toBe(true)
        })

        it('marks a scan whose results expired while the tab was hidden when it is shown again', async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
          saveHistory([
            ended('job-a', 1, 'done', {
              resultsExpireAt: new Date(Date.now() + 60_000).toISOString(),
            }),
          ])
          const store = await newStore()
          store.checkScanResults()
          await vi.advanceTimersByTimeAsync(0)
          getUnmatchedScanStatus.mockClear()

          // A hidden tab's timers are held back: the time passes without them
          vi.setSystemTime(Date.now() + 120_000)
          document.dispatchEvent(new Event('visibilitychange'))

          expect(store.scanHistory[0]?.resultsGone).toBe(true)
          expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
        })

        it('asks once about a finished scan whose expiry it does not know, and keeps it', async () => {
          saveHistory([ended('job-a', 1)])
          const store = await newStore()
          getUnmatchedScanStatus.mockResolvedValue({
            jobExternalId: 'job-a',
            status: 'Completed',
            expiresAt: '2099-01-01T00:00:00Z',
          })

          store.checkScanResults()
          await vi.waitFor(() => expect(store.scanHistory[0]?.resultsExpireAt).toBeTruthy())
          store.checkScanResults()
          await settle()

          expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
          // Asking whether the results still exist does not download them
          expect(getUnmatchedResults).not.toHaveBeenCalled()
          expect(store.scanHistory[0]).toMatchObject({ status: 'done', itemCount: 3 })
          expect(store.scanHistory[0]?.resultsGone).toBeFalsy()
          expect(store.scanHistory[0]?.resultsExpireAt).toBe('2099-01-01T00:00:00Z')
        })

        it('asks once after a page load about every watched scan, even with a known expiry (the server may have restarted)', async () => {
          const later = new Date(Date.now() + 600_000).toISOString()
          saveHistory([
            ended('job-a', 1, 'done', { resultsExpireAt: later }),
            ended('job-b', 2, 'done', { resultsExpireAt: later }),
            ended('job-older', 1, 'done', { resultsExpireAt: later }),
          ])
          const store = await newStore()
          getUnmatchedScanStatus.mockImplementation((jobExternalId: string) =>
            jobExternalId === 'job-a'
              ? Promise.reject(notFound())
              : Promise.resolve({
                  jobExternalId,
                  status: 'Completed',
                  expiresAt: '2099-01-01T00:00:00Z',
                }),
          )

          store.checkScanResults()
          await vi.waitFor(() => expect(store.scanHistory[0]?.resultsGone).toBe(true))
          // Library Import or Jobs opened later in the same page load: nothing more to ask
          store.checkScanResults()
          await settle()

          expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(2)
          // Already replaced by a newer scan of its folder: stale anyway, not asked about
          expect(getUnmatchedScanStatus).not.toHaveBeenCalledWith('job-older')
          expect(store.scanHistory[1]?.resultsGone).toBeFalsy()
          expect(
            JSON.parse(localStorage.getItem('listenarr.libraryImport.scanHistory') ?? '[]')[0],
          ).toMatchObject({ resultsGone: true })
        })

        it('restores the saved scans before its first check, wherever it is called from first (Jobs opened directly)', async () => {
          saveHistory([
            ended('job-a', 1, 'done', {
              resultsExpireAt: new Date(Date.now() + 600_000).toISOString(),
            }),
          ])
          const store = await newStore()

          // The Jobs page checks before the app has restored anything
          store.checkScanResults()
          store.checkScanResults()
          await settle()

          expect(store.scanHistory.map((task) => task.jobExternalId)).toEqual(['job-a'])
          expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
        })

        it('never watches a scan that found nothing: it has no results to lose', async () => {
          saveHistory([
            ended('job-empty', 1, 'done', {
              itemCount: 0,
              resultsExpireAt: new Date(Date.now() - 1_000).toISOString(),
            }),
          ])
          const store = await newStore()

          store.checkScanResults()
          reconnect()
          scanEnds('job-elsewhere')
          await settle()

          expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
          expect(store.scanHistory[0]?.resultsGone).toBeFalsy()
        })

        it('never asks about a failed or canceled scan', async () => {
          saveHistory([ended('job-failed', 1, 'failed'), ended('job-canceled', 2, 'canceled')])
          const store = await newStore()

          store.checkScanResults()
          reconnect()
          scanEnds('job-elsewhere')
          await settle()

          expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
          expect(store.scanHistory.every((task) => !task.resultsGone)).toBe(true)
        })

        it('asks again about the scans it watches when SignalR reconnects (a restart)', async () => {
          const later = new Date(Date.now() + 600_000).toISOString()
          saveHistory([
            ended('job-latest', 1, 'done', { resultsExpireAt: later }),
            ended('job-older', 1, 'done', { resultsExpireAt: later }),
            ended('job-gone', 2, 'done', { resultsGone: true }),
          ])
          const store = await newStore()
          store.checkScanResults()
          await settle()
          getUnmatchedScanStatus.mockClear()
          getUnmatchedScanStatus.mockRejectedValue(notFound())

          reconnect()

          await vi.waitFor(() => expect(store.scanHistory[0]?.resultsGone).toBe(true))
          expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-latest')
        })

        it('does not ask when SignalR connects for the first time', async () => {
          saveHistory([
            ended('job-a', 1, 'done', {
              resultsExpireAt: new Date(Date.now() + 600_000).toISOString(),
            }),
          ])
          const store = await newStore()
          store.checkScanResults()
          await settle()
          getUnmatchedScanStatus.mockClear()

          signalR.isConnected = true
          for (const handler of [...signalR.connected]) handler()
          await settle()

          expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
        })

        it('asks when a scan it does not know ends (another tab may have replaced a folder’s results)', async () => {
          const later = new Date(Date.now() + 600_000).toISOString()
          saveHistory([
            ended('job-a', 1, 'done', { resultsExpireAt: later }),
            ended('job-b', 2, 'canceled'),
          ])
          const store = await newStore()
          store.checkScanResults()
          await settle()
          getUnmatchedScanStatus.mockClear()

          scanEnds('job-a')
          scanEnds('job-b')
          await settle()
          expect(getUnmatchedScanStatus).not.toHaveBeenCalled()

          getUnmatchedScanStatus.mockRejectedValue(notFound())
          scanEnds('job-from-another-tab')

          await vi.waitFor(() => expect(store.scanHistory[0]?.resultsGone).toBe(true))
          expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
        })

        it('never asks again about a scan whose results are gone', async () => {
          saveHistory([ended('job-a', 1)])
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValue(notFound())
          store.checkScanResults()
          await vi.waitFor(() => expect(store.scanHistory[0]?.resultsGone).toBe(true))

          reconnect()
          scanEnds('job-from-another-tab')
          store.checkScanResults()
          await settle()

          expect(getUnmatchedScanStatus).toHaveBeenCalledOnce()
        })

        // A check or a start that comes after (a late mount, a lock queued before): nothing listens
        // again that nothing would remove
        it('listens to nothing once disposed, even when asked to check the scans', async () => {
          const store = await newStore()
          store.$dispose()

          store.checkScanResults()
          await store.triggerScan(1)
          await flushPromises()

          expect(
            signalR.connected.size + signalR.disconnected.size + signalR.scanComplete.size,
          ).toBe(0)
        })

        it('stops listening, and leaves no timer, once the store is disposed', async () => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
          })
          saveHistory([
            ended('job-a', 1, 'done', {
              resultsExpireAt: new Date(Date.now() + 60_000).toISOString(),
            }),
          ])
          const removeListener = vi.spyOn(document, 'removeEventListener')
          const store = await newStore()
          store.checkScanResults()
          await vi.advanceTimersByTimeAsync(0)
          expect(vi.getTimerCount()).toBe(1)

          store.$dispose()

          expect(
            signalR.connected.size + signalR.disconnected.size + signalR.scanComplete.size,
          ).toBe(0)
          expect(removeListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
          expect(vi.getTimerCount()).toBe(0)
        })

        // A cancel waiting to be sent again, and a start waiting to be asked about again
        it('leaves no retry timer once the store is disposed', async () => {
          vi.useFakeTimers({
            toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
          })
          const store = await newStore()
          getUnmatchedResults.mockResolvedValue(running('job-1'))
          await store.triggerScan(1)
          cancelUnmatchedScan.mockRejectedValueOnce(new Error('Network error'))
          await store.cancelScan()
          scanUnmatchedFiles.mockRejectedValueOnce(new Error('Network error'))
          await store.triggerScan(2)
          expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2)

          store.$dispose()

          expect(vi.getTimerCount()).toBe(0)
        })

        it('arms no expiry timer once disposed, when a check answers late', async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
          saveHistory([ended('job-a', 1)])
          const status = deferred<{ status: string; expiresAt: string }>()
          getUnmatchedScanStatus.mockReturnValue(status.promise)
          const store = await newStore()
          store.checkScanResults()

          store.$dispose()
          status.resolve({
            status: 'Completed',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          })
          for (let microtask = 0; microtask < 10; microtask += 1) await Promise.resolve()

          expect(vi.getTimerCount()).toBe(0)
        })

        it('listens once, however often the scans are restored', async () => {
          const store = await newStore()

          store.checkScanResults()
          store.checkScanResults()

          expect(signalR.connected.size).toBe(1)
          expect(signalR.scanComplete.size).toBe(1)
        })

        it('retries a starting scan the server could not be asked about when SignalR reconnects', async () => {
          localStorage.setItem(
            'listenarr.libraryImport.scanTask',
            JSON.stringify({
              ...savedTask('starting'),
              jobExternalId: 'job-picked',
              startedAt: new Date().toISOString(),
              finishedAt: null,
            }),
          )
          const store = await newStore()
          getUnmatchedScanStatus.mockRejectedValueOnce(new Error('Network error'))
          store.checkScanResults()
          await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalledOnce())
          await settle()
          expect(store.scanTask?.status).toBe('starting')
          getUnmatchedScanStatus.mockResolvedValue({
            jobExternalId: 'job-picked',
            status: 'Completed',
          })
          getUnmatchedResults.mockResolvedValue(completed('job-picked', '/srv/1/A.mp3'))

          reconnect()

          await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        })
      })

      it('keeps a finished scan when the server cannot be reached', async () => {
        localStorage.setItem('listenarr.libraryImport.scanTask', JSON.stringify(savedTask('done')))
        const store = await newStore()
        getUnmatchedScanStatus.mockRejectedValue(new Error('Network error'))

        store.checkScanResults()

        await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalledWith('job-1'))
        await flushPromises()
        expect(store.scanTask).toMatchObject({ status: 'done', itemCount: 3 })
      })

      it('does not forget a new scan started while the old one was being checked', async () => {
        localStorage.setItem('listenarr.libraryImport.scanTask', JSON.stringify(savedTask('done')))
        const store = await newStore()
        let forgetOldJob!: () => void
        const oldJobCheck = new Promise<never>((_, reject) => {
          forgetOldJob = () => reject(Object.assign(new Error('Not found'), { status: 404 }))
        })
        getUnmatchedScanStatus.mockImplementation(() => oldJobCheck)
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(completed(jobExternalId, '/srv/2/B.mp3')),
        )
        nextJobExternalIds('job-2')
        store.checkScanResults()

        await store.triggerScan(2)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        forgetOldJob()
        await flushPromises()

        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'done' })
      })

      it('says so when the server no longer knows the scan', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify(savedTask('running')),
        )
        const store = await newStore()
        getUnmatchedResults.mockRejectedValue(
          Object.assign(new Error('Not found'), { status: 404 }),
        )

        store.checkScanResults()

        await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
        expect(store.scanTask?.error).toContain('no longer has this scan')
        expect(store.scanTask?.errorReason).toBe('scan-lost')
      })
    })

    describe("a folder's latest scan", () => {
      it('says the folder cannot be opened when the server refuses to scan it', async () => {
        const store = await newStore()
        scanUnmatchedFiles.mockRejectedValue(
          Object.assign(new Error('API error: 409 {...}'), {
            status: 409,
            body: JSON.stringify({
              message: 'This folder is not currently available.',
              code: 'root_folder_scan_unavailable',
            }),
          }),
        )

        await store.triggerScan(1)

        expect(store.scanTask).toMatchObject({
          status: 'failed',
          errorReason: 'folder-inaccessible',
        })
      })

      it("gives the server's own message when a scan cannot start", async () => {
        const store = await newStore()
        scanUnmatchedFiles.mockRejectedValue(
          Object.assign(new Error('API error: 503 {"message":"Database is busy"}'), {
            status: 503,
            body: JSON.stringify({ message: 'Database is busy' }),
          }),
        )

        await store.triggerScan(1)

        expect(store.scanTask).toMatchObject({
          status: 'failed',
          errorReason: 'start-failed',
          error: 'Database is busy',
        })
      })

      it('leaves the earlier scan of its folder current when the server refuses its start', async () => {
        const store = await newStore()
        nextJobExternalIds('job-1', 'job-2')
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(completed(jobExternalId, '/srv/1/A.mp3')),
        )
        await store.triggerScan(1)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        scanUnmatchedFiles.mockRejectedValue(
          Object.assign(new Error('API error: 409 {...}'), {
            status: 409,
            body: JSON.stringify({
              message: 'This folder is not currently available.',
              code: 'root_folder_scan_unavailable',
            }),
          }),
        )

        await store.triggerScan(1)

        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'failed' })
        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1' })
        expect(store.scanHistory[0]?.stale).toBeFalsy()
      })

      it('keeps the raw response out of why a scan could not start', async () => {
        const store = await newStore()
        scanUnmatchedFiles.mockRejectedValue(
          Object.assign(new Error('API error: 500 <html>Internal error</html>'), {
            status: 500,
            body: '<html>Internal error</html>',
          }),
        )

        await store.triggerScan(1)

        expect(store.scanTask?.errorReason).toBe('start-failed')
        expect(store.scanTask?.error).not.toContain('API error')
        expect(store.scanTask?.error).not.toContain('<html>')
      })

      it('gives the latest scan of each folder, whichever folder is shown', async () => {
        const store = await newStore()
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(
            jobExternalId === 'job-1' ? completed(jobExternalId) : running(jobExternalId),
          ),
        )
        await store.triggerScan(1)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        await store.triggerScan(2)

        expect(store.latestScanOf(1)).toMatchObject({ jobExternalId: 'job-1', status: 'done' })
        expect(store.latestScanOf(2)).toMatchObject({ jobExternalId: 'job-2', status: 'running' })
        expect(store.latestScanOf(3)).toBeNull()
      })

      it('leaves a scan that already ended as it ended when asked to cancel it', async () => {
        const store = await newStore()
        nextJobExternalIds('job-1')
        getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))
        await store.triggerScan(1)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))

        await store.cancelScan({ showPreviousResults: false })

        expect(cancelUnmatchedScan).not.toHaveBeenCalled()
        expect(store.scanTask?.status).toBe('done')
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
    })

    describe("the session's scan history", () => {
      const HISTORY_KEY = 'listenarr.libraryImport.scanHistory'
      // An ended scan saved by an earlier page, of folder 1 unless said
      const savedScan = (index: number, rootFolderId = 1) => ({
        jobExternalId: `old-${index}`,
        rootFolderId,
        folderName: 'A',
        status: 'done',
        startedAt: '2026-10-21T10:00:00Z',
        finishedAt: '2026-10-21T10:01:00Z',
        error: null,
        itemCount: 0,
      })

      async function scanTwice() {
        const store = await newStore()
        nextJobExternalIds('job-1-1', 'job-1-2')
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(completed(jobExternalId, `/srv/${jobExternalId}.mp3`)),
        )
        await store.triggerScan(1)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        await store.triggerScan(1)
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
        return store
      }

      it('keeps the previous scans when a new one starts, newest first', async () => {
        const store = await scanTwice()

        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1-2' })
        expect(store.scanHistory).toHaveLength(1)
        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1-1', status: 'done' })
        expect(store.scanHistory[0]!.jobExternalId).not.toBe(store.scanTask!.jobExternalId)
        expect(JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')).toHaveLength(1)
      })

      it('keeps a scan canceled before another one starts', async () => {
        const store = await newStore()
        getUnmatchedResults.mockImplementation((jobExternalId: string) =>
          Promise.resolve(running(jobExternalId)),
        )
        await store.triggerScan(1)

        await store.cancelScan()
        await store.triggerScan(2)

        expect(store.scanHistory.map((task) => [task.jobExternalId, task.status])).toEqual([
          ['job-1', 'canceled'],
        ])
        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'running' })
      })

      it('brings the history back after a reload', async () => {
        await scanTwice()
        const history = localStorage.getItem(HISTORY_KEY)
        setActivePinia(createPinia())
        vi.resetModules()
        localStorage.setItem(HISTORY_KEY, history!)

        const store = await newStore()
        store.checkScanResults()

        expect(store.scanHistory).toHaveLength(1)
        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1-1' })
      })

      // The latest scan of each folder is kept whatever its state; behind them, the 50 newest stale
      // ones (replaced, or their results gone)
      it('keeps the 50 newest stale scans, the scan replacing them excepted', async () => {
        localStorage.setItem(
          HISTORY_KEY,
          JSON.stringify(Array.from({ length: 50 }, (_, index) => savedScan(index))),
        )
        const store = await scanTwice()

        // job-1-2 is the folder's latest; job-1-1 and old-0 to old-48 the 50 stale ones
        expect(store.scanHistory).toHaveLength(50)
        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1-1' })
        expect(store.scanHistory.at(-1)).toMatchObject({ jobExternalId: 'old-48' })
      })

      it('keeps the latest scan of another folder however old, beyond the 50 stale ones', async () => {
        localStorage.setItem(
          HISTORY_KEY,
          JSON.stringify([
            ...Array.from({ length: 60 }, (_, index) => savedScan(index)),
            savedScan(60, 9),
          ]),
        )
        const store = await newStore()

        store.checkScanResults()

        // old-0, folder 1's latest, then its 50 newest stale scans, then folder 9's only scan
        const kept = store.scanHistory.map((task) => task.jobExternalId)
        expect(kept).toHaveLength(52)
        expect(kept.slice(0, 51)).toEqual(Array.from({ length: 51 }, (_, index) => `old-${index}`))
        expect(kept.at(-1)).toBe('old-60')
      })

      // Erased by the trim, its cancel would never be sent again
      it('keeps a stale scan whose cancel is unconfirmed beyond the 50', async () => {
        localStorage.setItem(
          HISTORY_KEY,
          JSON.stringify([
            ...Array.from({ length: 51 }, (_, index) => savedScan(index)),
            { ...savedScan(51), status: 'canceled', cancelUnconfirmed: true },
          ]),
        )
        cancelUnmatchedScan.mockReturnValue(new Promise(() => undefined))
        const store = await newStore()

        store.checkScanResults()

        expect(store.scanHistory.map((task) => task.jobExternalId)).toContain('old-51')
        expect(cancelUnmatchedScan).toHaveBeenCalledWith('old-51')
      })

      it('counts a stale current scan among the 50, and never erases it', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({ ...savedScan(99), status: 'done', itemCount: 2, resultsGone: true }),
        )
        localStorage.setItem(
          HISTORY_KEY,
          JSON.stringify(Array.from({ length: 60 }, (_, index) => savedScan(index))),
        )
        const store = await newStore()

        store.checkScanResults()

        expect(store.scanTask).toMatchObject({ jobExternalId: 'old-99' })
        expect(store.scanHistory).toHaveLength(49)
        expect(store.scanHistory.at(-1)).toMatchObject({ jobExternalId: 'old-48' })
      })

      // Cleared from the Jobs page: gone from the scan history too, one list for both
      it('erases a dismissed scan, from the history or the current one', async () => {
        const store = await scanTwice()

        store.dismissScan(store.scanHistory[0]!.jobExternalId)
        expect(store.scanHistory).toEqual([])
        expect(JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')).toEqual([])

        store.dismissScan(store.scanTask!.jobExternalId)
        expect(store.scanTask).toBeNull()
        expect(localStorage.getItem('listenarr.libraryImport.scanTask')).toBeNull()
      })

      // Stale is final: erasing the scan that replaced it does not bring an older scan back
      it('keeps a replaced scan stale once the scan that replaced it is erased', async () => {
        const store = await scanTwice()
        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1-1', stale: true })

        store.dismissScan(store.scanTask!.jobExternalId)

        expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1-1', stale: true })
        expect(JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')[0]).toMatchObject({
          jobExternalId: 'job-1-1',
          stale: true,
        })
        // Not watched any more: a stale scan is never asked about
        getUnmatchedScanStatus.mockClear()
        store.checkScanResults()
        expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      })

      // Erased, its cancel would never be sent again: the server could run the scan the user canceled
      it('keeps a scan whose cancel is unconfirmed when asked to erase it', async () => {
        localStorage.setItem(
          HISTORY_KEY,
          JSON.stringify([{ ...savedScan(0), status: 'canceled', cancelUnconfirmed: true }]),
        )
        cancelUnmatchedScan.mockReturnValue(new Promise(() => undefined))
        const store = await newStore()
        store.checkScanResults()

        await store.deleteScans(['old-0'])

        expect(store.scanHistory.map((task) => task.jobExternalId)).toEqual(['old-0'])
      })

      // Saved before scans were named by a job external id: it can't be followed nor told apart
      it('drops a saved scan that has no job external id', async () => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            id: 'library-import-scan-1',
            jobId: 'job-1',
            rootFolderId: 1,
            status: 'done',
            startedAt: '2026-10-21T10:40:00Z',
            finishedAt: '2026-10-21T10:42:00Z',
            error: null,
            itemCount: 3,
          }),
        )
        const store = await newStore()
        getUnmatchedResults.mockResolvedValue(completed('job-1'))

        store.checkScanResults()

        expect(store.scanTask).toBeNull()
        expect(getUnmatchedResults).not.toHaveBeenCalled()
      })

      // A broken entry (a hand edit, another version) would be asked about, or sent again, forever
      it.each([
        ['an unreadable start time', { startedAt: 'not a date' }],
        ['an unknown status', { status: 'paused' }],
        ['a folder that is not a number', { rootFolderId: '1' }],
      ])('drops a saved scan with %s', async (_, broken) => {
        localStorage.setItem(
          'listenarr.libraryImport.scanTask',
          JSON.stringify({
            jobExternalId: 'job-1',
            rootFolderId: 1,
            status: 'starting',
            startedAt: new Date().toISOString(),
            finishedAt: null,
            error: null,
            itemCount: null,
            ...broken,
          }),
        )
        const store = await newStore()

        store.checkScanResults()

        expect(store.scanTask).toBeNull()
        expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
        expect(scanUnmatchedFiles).not.toHaveBeenCalled()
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
      getUnmatchedResults.mockResolvedValue(completed('job-2', '/srv/2/B.mp3'))

      await store.triggerScan(2)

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
      getUnmatchedResults.mockImplementation((jobExternalId: string) =>
        Promise.resolve(
          jobExternalId === 'job-1' ? running('job-1') : completed(jobExternalId, '/srv/1/A.mp3'),
        ),
      )

      await store.triggerScan(1)
      await store.cancelScan()
      await store.triggerScan(1)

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
      getUnmatchedResults.mockResolvedValue(completed('job-4', '/srv/4/A.mp3'))

      store.startProcessing()
      await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
      await store.triggerScan(4)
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
      getUnmatchedResults.mockResolvedValue({
        ...completed('job-5', '/srv/5/B1.mp3', '/srv/5/B2.mp3'),
        items: scanItems,
      })

      store.startProcessing()
      await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
      await store.triggerScan(5)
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

  it('ignores foreign scan completions', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()

    nextJobExternalIds('own-job')
    scanUnmatchedFiles.mockImplementation(async () => {
      await unmatchedScanHandler?.({ jobExternalId: 'foreign-job' })
      return { jobExternalId: 'own-job' }
    })
    getUnmatchedResults.mockImplementation(async (jobExternalId: string) => {
      expect(jobExternalId).toBe('own-job')
      return {
        jobExternalId,
        status: 'Completed',
        error: null,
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
      }
    })

    await store.triggerScan(7)
    await unmatchedScanHandler?.({ jobExternalId: 'foreign-job' })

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
