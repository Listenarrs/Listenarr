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
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useToast } from '@/services/toastService'
import { RESULTS_FADE_MS } from '@/stores/libraryImportResultsStaging'
import {
  disposeStores,
  getSavedUnmatchedFiles,
  newStore,
  nextJobExternalIds,
  resetHarness,
  running,
  serverSays,
  completed,
  getUnmatchedJobs,
  scanEnds,
  unmatchedFile,
} from './support/libraryImportScanHarness'
import {
  anotherBrowserCompletes,
  expectFadeThenNewRows,
  followedScanCompletes,
  hideTab,
  listedJob,
  matchingHeld,
  NEWER_AT,
  pageShowingFolder1,
  paths,
  savedResults,
  SHOWN_AT,
  toastMessages,
} from './support/libraryImportNewerResultsHelpers'

vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock(
  '@/services/signalr',
  async () => (await import('./support/libraryImportScanHarness')).signalRModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

describe('the results of a scan another browser ran on the folder shown', () => {
  beforeEach(() => {
    resetHarness()
    useToast().toasts.splice(0)
    // The page clock: the fade and its wait are driven by the test
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    // jsdom's own: visible
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  describe('while Start Matching is not running', () => {
    it('fades the rows of a scan learnt already completed through the job list, loads the new ones and says so', async () => {
      const store = await pageShowingFolder1()

      anotherBrowserCompletes()

      await expectFadeThenNewRows(store)
      expect(paths(store)).toEqual(['/srv/1/B.mp3'])
    })

    it('does the same for a scan it followed to its end', async () => {
      const store = await pageShowingFolder1()

      await followedScanCompletes(store)

      await expectFadeThenNewRows(store)
      expect(paths(store)).toEqual(['/srv/1/B.mp3'])
    })

    it('shows the new rows plainly, with no toast, in a tab nobody sees', async () => {
      const store = await pageShowingFolder1()
      hideTab()

      anotherBrowserCompletes()

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('shows the new rows of a followed scan plainly in a tab nobody sees', async () => {
      const store = await pageShowingFolder1()
      hideTab()

      await followedScanCompletes(store)

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('leaves the rows alone when the scan was of another folder', async () => {
      const store = await pageShowingFolder1()
      getUnmatchedJobs.mockResolvedValue([listedJob({ rootFolderPath: '/srv/2' })])

      scanEnds('elsewhere-1')

      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
      await flushPromises()
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    })

    it('leaves the rows alone when the scan finished before the results shown', async () => {
      const store = await pageShowingFolder1()
      getUnmatchedJobs.mockResolvedValue([listedJob({ completedAt: '2026-10-21T09:00:00Z' })])
      savedResults('/srv/1/B.mp3', '2026-10-21T09:00:00Z')

      scanEnds('elsewhere-1')

      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it.each([
      ['Failed', 'A scan of Folder 1 from another browser failed: Scan failed'],
      ['Canceled', 'A scan of Folder 1 from another browser was canceled'],
    ])(
      'does not load the saved results of a scan another browser ended %s (it says how it ended)',
      async (status, notice) => {
        const store = await pageShowingFolder1()
        getUnmatchedJobs.mockResolvedValue([listedJob({ status })])
        savedResults('/srv/1/B.mp3', NEWER_AT)

        scanEnds('elsewhere-1')

        await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
        await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
        await flushPromises()
        expect(paths(store)).toEqual(['/srv/1/A.mp3'])
        expect(toastMessages()).toEqual([notice])
      },
    )

    it('leaves the rows alone while this browser scans the folder', async () => {
      const store = await pageShowingFolder1()
      nextJobExternalIds('own-1')
      serverSays(running)
      await store.triggerScan(1)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))

      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
      await flushPromises()
      expect(store.refreshingResults).toBe(false)
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()

      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    // A folder with no rows to show is a state of the area like any other: the change is staged
    it.each([
      ['the job list', () => anotherBrowserCompletes()],
      [
        'its follower',
        (store: Awaited<ReturnType<typeof newStore>>) => followedScanCompletes(store),
      ],
    ])('stages the results in a folder that showed no rows (%s)', async (_, ends) => {
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: SHOWN_AT })
      const store = await newStore()
      useRootFoldersStore().folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
      store.setPageShown(true)
      await store.initFromRootFolder(1)
      await store.checkScanResults()
      await flushPromises()

      await ends(store)

      await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
      expect(paths(store)).toEqual([])
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(toastMessages()).toEqual(['Newer scan results received for Folder 1'])
      // Not played again when the page is seen again
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()
      expect(toastMessages()).toHaveLength(1)
    })

    it('leaves the rows alone for a scan found when the page opened', async () => {
      getUnmatchedJobs.mockResolvedValue([listedJob()])
      // The rows shown are older than the job: the folder's own load, after the restore, brings
      // the newest ones, so the job is not news
      savedResults('/srv/1/A.mp3', SHOWN_AT)
      const store = await newStore()
      useRootFoldersStore().folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
      store.setPageShown(true)
      await store.initFromRootFolder(1)
      getSavedUnmatchedFiles.mockClear()

      await store.checkScanResults()
      await flushPromises()

      expect(store.scanHistory).toHaveLength(1)
      expect(store.refreshingResults).toBe(false)
      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
    })
  })

  describe('while Start Matching is running on the folder', () => {
    it.each([
      ['the job list', async () => anotherBrowserCompletes()],
      [
        'its follower',
        async (store: Awaited<ReturnType<typeof newStore>>) => followedScanCompletes(store),
      ],
    ])(
      'keeps the rows until matching ends, then fades them, loads the new ones and says so (%s)',
      async (_, anotherBrowserEnds) => {
        const store = await pageShowingFolder1()
        const search = await matchingHeld(store)

        await anotherBrowserEnds(store)
        await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
        await flushPromises()
        expect(paths(store)).toEqual(['/srv/1/A.mp3'])
        expect(store.refreshingResults).toBe(false)
        expect(toastMessages()).toEqual([])
        getSavedUnmatchedFiles.mockClear()

        search.resolve([])
        await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
        // The old rows fade out before they are replaced
        expect(paths(store)).toEqual(['/srv/1/A.mp3'])
        expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

        await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
        expect(getSavedUnmatchedFiles).toHaveBeenCalledWith(1)
        expect(store.refreshingResults).toBe(false)
        expect(toastMessages()).toEqual(['Newer scan results received for Folder 1'])
      },
    )

    it('loads the rows plainly when the tab was hidden by the time matching ended', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      hideTab()

      search.resolve([])

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('does not wait for the fade when the user asked for reduced motion', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
      }))
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))

      search.resolve([])
      // No timer is moved: there is no fade to wait for
      await flushPromises()
      await flushPromises()

      expect(paths(store)).toEqual(['/srv/1/B.mp3'])
      expect(toastMessages()).toEqual(['Newer scan results received for Folder 1'])
    })

    it('keeps the matches already made', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      store.items['/srv/1/A.mp3']!.hasSearched = true
      anotherBrowserCompletes()
      getSavedUnmatchedFiles.mockResolvedValue({
        items: [unmatchedFile('/srv/1/A.mp3'), unmatchedFile('/srv/1/B.mp3')],
        lastScannedAt: NEWER_AT,
      })
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))

      search.resolve([])
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/A.mp3', '/srv/1/B.mp3']))
      expect(store.items['/srv/1/A.mp3']?.hasSearched).toBe(true)
    })

    it('forgets the new results when the user shows another folder meanwhile', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))

      await store.initFromRootFolder(2)
      getSavedUnmatchedFiles.mockClear()
      search.resolve([])
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()

      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('forgets them when this browser starts its own scan of the folder meanwhile', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      nextJobExternalIds('own-1')
      serverSays(running)

      await store.triggerScan(1)
      getSavedUnmatchedFiles.mockClear()
      search.resolve([])
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()

      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
      expect(toastMessages()).toEqual([])
    })

    it('forgets them when the scan turns replaced meanwhile', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      // What the server holds for the folder now is not newer than what the page showed
      savedResults('/srv/1/A.mp3', SHOWN_AT)
      serverSays((jobExternalId) => ({
        jobExternalId,
        status: 'Replaced',
        replacedBy: 'newer',
        items: [],
      }))
      scanEnds('newer')
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('replaced'))
      await flushPromises()
      getSavedUnmatchedFiles.mockClear()

      search.resolve([])
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()

      expect(toastMessages()).toEqual([])
    })

    it('stops the fade when the user shows another folder during it', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      search.resolve([])
      await vi.waitFor(() => expect(store.refreshingResults).toBe(true))

      await store.initFromRootFolder(2)
      getSavedUnmatchedFiles.mockClear()
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()

      expect(store.refreshingResults).toBe(false)
      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
      expect(toastMessages()).toEqual([])
    })

    it('says nothing when the new results cannot be loaded, and keeps the rows', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      getSavedUnmatchedFiles.mockRejectedValue(new Error('Network error'))

      search.resolve([])
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()

      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('stops its fade and its wait when the store is disposed', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      search.resolve([])
      await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
      getSavedUnmatchedFiles.mockClear()

      store.$dispose()

      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS * 2)
      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
      expect(toastMessages()).toEqual([])
    })
  })

  describe('a scan of this browser', () => {
    it('keeps replacing the rows when it completes', async () => {
      const store = await pageShowingFolder1()
      nextJobExternalIds('own-1')
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/C.mp3'))

      await store.triggerScan(1)

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      expect(paths(store)).toEqual(['/srv/1/C.mp3'])
      expect(toastMessages()).toEqual([])
    })
  })
})
