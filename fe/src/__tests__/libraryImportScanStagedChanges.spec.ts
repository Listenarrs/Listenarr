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
import { watch } from 'vue'
import { useToast } from '@/services/toastService'
import { useHiddenKeys } from '@/composables/useHiddenKeys'
import { ERASED_JOBS_STORAGE_KEY } from '@/utils/jobDisplay'
import {
  deferred,
  disposeStores,
  otherBrowser,
  runningEvent,
  serverPushes,
  getSavedUnmatchedFiles,
  getUnmatchedJobs,
  nextJobExternalIds,
  queued,
  reconnect,
  resetHarness,
  running,
  serverSays,
  unmatchedFile,
} from './support/libraryImportScanHarness'
import {
  hideTab,
  listedJob,
  anotherBrowserCompletes,
  matchingHeld,
  NEWER_AT,
  pageShowingFolder1,
  pushListedJob,
  paths,
  REVEAL_MS,
  revealOff,
  revealOn,
  revealsPlayed,
  savedResults,
  showTab,
  toastMessages,
} from './support/libraryImportNewerResultsHelpers'

vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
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

type Store = Awaited<ReturnType<typeof pageShowingFolder1>>

// Another browser's scan of folder 1 as the server lists it
const elsewhere = (extra: Record<string, unknown> = {}) => {
  getUnmatchedJobs.mockResolvedValue([listedJob(extra)])
  pushListedJob(listedJob(extra))
}

// What the user sees of a change he did not cause: the new state, with the reveal's line over it for
// the time it lasts, and no toast
async function expectStaged(store: Store, after: string, line: string) {
  await vi.waitFor(() => expect(store.resultsReveal.revealText).toBe(line))
  expect(store.resultsReveal.revealing).toBe(true)
  expect(store.resultsArea?.kind).toBe(after)
  expect(toastMessages()).toEqual([])
  await vi.advanceTimersByTimeAsync(REVEAL_MS)
  expect(store.resultsReveal.revealing).toBe(false)
}

// A scan from elsewhere that runs: its wheel, with the line saying whose scan it is, and no toast
async function expectWheel(store: Store, line: string) {
  await vi.waitFor(() => expect(store.resultsReveal.pendingText).toBe(line))
  expect(store.resultsReveal.pending).toBe(true)
  expect(store.resultsArea?.kind).toBe('scanning')
  expect(toastMessages()).toEqual([])
}

describe('every change of the results area the user did not cause', () => {
  beforeEach(() => {
    resetHarness()
    // What the user erased is kept for the life of the tab: none in a new test
    useHiddenKeys(ERASED_JOBS_STORAGE_KEY).keys.value = []
    useToast().toasts.splice(0)
    revealOn()
    // The page clock: the reveal and its wait are driven by the test
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    revealOff()
    vi.unstubAllGlobals()
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  describe('in a tab that is seen', () => {
    it('stages a scan from elsewhere that found nothing', async () => {
      const store = await pageShowingFolder1()
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: NEWER_AT })

      elsewhere({ itemCount: 0 })

      await expectStaged(
        store,
        'empty',
        'All files are in your library, says a newer scan from another browser',
      )
      expect(paths(store)).toEqual([])
    })

    it('stages a scan from elsewhere that failed', async () => {
      const store = await pageShowingFolder1()

      elsewhere({ status: 'Failed' })

      await expectStaged(store, 'failed', 'A scan from another browser failed')
      // The saved results of the scan that failed are not loaded in its place
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    })

    it('stages a scan from elsewhere that was canceled', async () => {
      const store = await pageShowingFolder1()

      elsewhere({ status: 'Canceled' })

      await expectStaged(store, 'canceled', 'Canceled from another browser')
      // The saved results of the scan that failed are not loaded in its place
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    })

    it('stages a scan from elsewhere that started', async () => {
      const store = await pageShowingFolder1()
      serverSays(running)

      elsewhere({ status: 'Processing', completedAt: null })

      await expectWheel(store, 'Another browser is scanning Folder 1…')
      // The rows stay under the wheel
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    })

    it('does not stage a scan from elsewhere still waiting behind another, until it runs', async () => {
      const store = await pageShowingFolder1()
      serverSays(queued)

      elsewhere({ status: 'Queued', completedAt: null })
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('queued'))
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])

      // The server says its turn came
      serverPushes(runningEvent('elsewhere-1', {}, { origin: otherBrowser }))
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      await expectWheel(store, 'Another browser is scanning Folder 1…')
    })

    // The job list answers after the folder was shown (a slow server): what it brings is what the
    // page opened to see, not news
    it('does not stage a scan from elsewhere found when the page opened', async () => {
      serverSays(running)
      getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing', completedAt: null })])
      // A staged change loads under a wheel with no line first: the wheel goes straight to its line
      const wheels: string[] = []

      const store = await pageShowingFolder1({
        beforeCheck: (opened) =>
          watch(
            () => `${opened.resultsReveal.pending}|${opened.resultsReveal.pendingText}`,
            (wheel) => wheels.push(wheel),
            { flush: 'sync' },
          ),
      })
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(wheels).toEqual(['true|Another browser is scanning Folder 1…'])
      expect(store.resultsArea?.kind).toBe('scanning')
      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('does not stage a scan from elsewhere while this browser scans the folder', async () => {
      const store = await pageShowingFolder1()
      nextJobExternalIds('own-1')
      serverSays(running)
      await store.triggerScan(1)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))

      elsewhere({ status: 'Processing', completedAt: null })
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('waits for Start Matching to end before staging a failure', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)

      elsewhere({ status: 'Failed' })
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('failed'))
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(store.resultsArea?.kind).toBe('rows')
      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])

      search.resolve([])
      await expectStaged(store, 'failed', 'A scan from another browser failed')
    })

    it('reads the scans fresh when Start Matching ends: a scan another tab erased is not shown', async () => {
      const store = await pageShowingFolder1()
      const search = await matchingHeld(store)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      // The user erased it from the job log (it is no longer in the history)
      useHiddenKeys(ERASED_JOBS_STORAGE_KEY).hide(['elsewhere-1'])
      getSavedUnmatchedFiles.mockClear()

      search.resolve([])
      await vi.advanceTimersByTimeAsync(REVEAL_MS)
      await flushPromises()

      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
      expect(toastMessages()).toEqual([])
    })

    it('stages only the final state, with its toast, when several changes pile up', async () => {
      const store = await pageShowingFolder1()
      hideTab()
      elsewhere({ jobExternalId: 'elsewhere-1', status: 'Failed' })
      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('failed'))
      savedResults('/srv/1/B.mp3', NEWER_AT)
      getUnmatchedJobs.mockResolvedValue([
        listedJob({ jobExternalId: 'elsewhere-1', status: 'Failed' }),
        listedJob({ jobExternalId: 'elsewhere-2', enqueuedAt: '2026-10-21T10:02:00Z' }),
      ])
      pushListedJob(listedJob({ jobExternalId: 'elsewhere-2', enqueuedAt: '2026-10-21T10:02:00Z' }))
      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('rows'))
      expect(toastMessages()).toEqual([])

      const reveals = revealsPlayed(store)
      showTab()

      await vi.waitFor(() =>
        expect(reveals).toEqual(['Newer scan results from another browser: 1 unmatched file']),
      )
      await vi.advanceTimersByTimeAsync(REVEAL_MS)
      await flushPromises()
      // Played once, with no toast
      expect(reveals).toHaveLength(1)
      expect(toastMessages()).toEqual([])
    })
  })

  describe('in a tab that is not seen', () => {
    it('shows a failure plainly, and stages it when the tab is seen again', async () => {
      const store = await pageShowingFolder1()
      hideTab()

      elsewhere({ status: 'Failed' })

      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('failed'))
      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])

      const reveals = revealsPlayed(store)
      showTab()

      await vi.waitFor(() => expect(reveals).toEqual(['A scan from another browser failed']))
      expect(toastMessages()).toEqual([])
      // Seen now: seeing it again says nothing more
      showTab()
      await vi.advanceTimersByTimeAsync(REVEAL_MS)
      await flushPromises()
      expect(reveals).toHaveLength(1)
    })
  })

  describe('the same change reported twice', () => {
    it('is loaded once, and played once when the tab is seen, when the server says it again meanwhile', async () => {
      const store = await pageShowingFolder1()
      hideTab()
      getUnmatchedJobs.mockResolvedValue([listedJob()])
      const asked = deferred<{ items: unknown[]; lastScannedAt: string }>()
      const loaded = deferred<{ items: unknown[]; lastScannedAt: string }>()
      getSavedUnmatchedFiles.mockClear()
      getSavedUnmatchedFiles.mockReturnValueOnce(asked.promise).mockReturnValueOnce(loaded.promise)

      // The server is asked about the folder (a reconnection), and the job list brings the scan: its
      // results are on their way when the server answers that they are there
      reconnect()
      await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(2))
      const newerResults = { items: [unmatchedFile('/srv/1/B.mp3')], lastScannedAt: NEWER_AT }
      asked.resolve(newerResults)
      await flushPromises()
      loaded.resolve(newerResults)

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      // The server is asked once more now that the results are in (what was held back meanwhile)
      await flushPromises()
      await flushPromises()
      const questionsBeforeSeen = getSavedUnmatchedFiles.mock.calls.length

      const reveals = revealsPlayed(store)
      showTab()
      await vi.waitFor(() =>
        expect(reveals).toEqual(['Newer scan results from another browser: 1 unmatched file']),
      )
      expect(toastMessages()).toEqual([])
      // Played, not loaded again: the tab shown asks the server once, as it always does
      expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(questionsBeforeSeen + 1)
    })
  })

  describe('a newer change while one is being loaded', () => {
    it('is loaded next, once the first is in', async () => {
      const store = await pageShowingFolder1()
      hideTab()
      getSavedUnmatchedFiles.mockClear()
      const firstLoad = deferred<{ items: unknown[]; lastScannedAt: string }>()
      getSavedUnmatchedFiles.mockReturnValueOnce(firstLoad.promise)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))

      // Another scan of the folder finished after it: the results on their way are already old
      const newestAt = '2026-10-21T10:09:00Z'
      getUnmatchedJobs.mockResolvedValue([
        listedJob({ jobExternalId: 'elsewhere-1' }),
        listedJob({
          jobExternalId: 'elsewhere-2',
          enqueuedAt: '2026-10-21T10:02:00Z',
          completedAt: newestAt,
        }),
      ])
      savedResults('/srv/1/C.mp3', newestAt)
      pushListedJob(
        listedJob({
          jobExternalId: 'elsewhere-2',
          enqueuedAt: '2026-10-21T10:02:00Z',
          completedAt: newestAt,
        }),
      )
      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(2))
      firstLoad.resolve({ items: [unmatchedFile('/srv/1/B.mp3')], lastScannedAt: NEWER_AT })

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/C.mp3']))
    })
  })

  describe('switching folders', () => {
    it('stages on a folder that changed while another was shown, when it is shown again', async () => {
      const store = await pageShowingFolder1()
      await store.initFromRootFolder(2)
      await flushPromises()
      await store.initFromRootFolder(1)
      await flushPromises()

      elsewhere({ rootFolderPath: '/srv/2', status: 'Failed' })
      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(REVEAL_MS)
      // Folder 1 is the one shown: it is not touched
      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])

      await store.initFromRootFolder(2)

      await vi.waitFor(() =>
        expect(store.resultsReveal.revealText).toBe('A scan from another browser failed'),
      )
      expect(toastMessages()).toEqual([])
    })

    it('says nothing on a folder that did not change since it was last seen', async () => {
      const store = await pageShowingFolder1()
      await store.initFromRootFolder(2)
      await flushPromises()
      await store.initFromRootFolder(1)
      await flushPromises()

      await store.initFromRootFolder(2)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('says nothing on the first visit of a folder, whatever happened to it', async () => {
      const store = await pageShowingFolder1()
      elsewhere({ rootFolderPath: '/srv/2', status: 'Failed' })
      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))

      await store.initFromRootFolder(2)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(store.resultsArea?.kind).toBe('failed')
      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])
    })
  })

  describe('what the user did himself', () => {
    it('does not stage the end or the cancel of a scan of this browser', async () => {
      const store = await pageShowingFolder1()
      nextJobExternalIds('own-1')
      serverSays(running)
      await store.triggerScan(1)
      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('scanning'))

      await store.cancelScan()
      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('canceled'))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(store.resultsReveal.revealing).toBe(false)
      expect(toastMessages()).toEqual([])
    })
  })

  describe('what the tab remembers of each folder', () => {
    it('is the state last seen, per folder', async () => {
      await pageShowingFolder1()

      expect(JSON.parse(sessionStorage.getItem('listenarr.libraryImport.seenResults.v2')!)).toEqual(
        { '1': { kind: 'rows', scanId: null, at: Date.parse('2026-10-21T10:00:00Z') } },
      )
    })
  })
})
