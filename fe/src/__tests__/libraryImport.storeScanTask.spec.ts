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
  deferred,
  disposeStores,
  failedEvent,
  failUnmatchedScan,
  getSavedUnmatchedFiles,
  newStore,
  nextJobExternalIds,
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
})
