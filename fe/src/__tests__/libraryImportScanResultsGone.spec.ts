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
import { useToast } from '@/services/toastService'
import {
  deferred,
  disposeStores,
  getSavedUnmatchedFiles,
  getUnmatchedJobs,
  jobChanges,
  newStore,
  nextJobExternalIds,
  reconnect,
  resetHarness,
  running,
  saveHistory,
  savedScan,
  scanEnds,
  serverSays,
  saveTask,
} from './support/libraryImportScanHarness'
import {
  hideTab,
  listedJob,
  matchingHeld,
  NEWER_AT,
  pageShowingFolder1,
  paths,
  REVEAL_MS,
  revealOff,
  revealOn,
  revealsPlayed,
  savedResults,
  showTab,
  SHOWN_AT,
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

const GONE_LINE = 'Results no longer available: the server no longer has them'

// The server restarted (or the results expired): it has nothing for any folder
const serverHasNoResults = () =>
  getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })

// The tab's rows are gone, and the reveal says why (a warning), with no toast
async function expectRowsCleared(store: Awaited<ReturnType<typeof newStore>>) {
  await vi.waitFor(() => expect(paths(store)).toEqual([]))
  expect(store.resultsReveal.revealText).toBe(GONE_LINE)
  expect(store.resultsReveal.revealTone).toBe('warning')
  expect(toastMessages()).toEqual([])
}

describe('rows shown while the server has no results for the folder', () => {
  beforeEach(() => {
    resetHarness()
    revealOn()
    useToast().toasts.splice(0)
    // The page clock: the reveal and its wait are driven by the test
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    revealOff()
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  it('clears the rows, shows the panel and says so after a reconnection, in a tab that is seen', async () => {
    const store = await pageShowingFolder1()
    serverHasNoResults()

    await reconnect()

    await expectRowsCleared(store)
    expect(store.resultsArea?.kind).toBe('gone')
    expect(store.resultsGoneFolderId).toBe(1)
    await vi.advanceTimersByTimeAsync(REVEAL_MS)
    expect(store.resultsReveal.revealing).toBe(false)
  })

  // The scan's own state is enough to know the folder shows results: no rows needed
  it('says so after a reconnection when the folder shows that all its files are in the library', async () => {
    const store = await pageShowingFolder1({ saved: 'nothing found' })
    expect(paths(store)).toEqual([])
    expect(store.resultsArea?.kind).toBe('empty')
    serverHasNoResults()

    await reconnect()

    await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('gone'))
    expect(store.resultsReveal.revealText).toBe(GONE_LINE)
    expect(toastMessages()).toEqual([])
  })

  it('says nothing after a reconnection for a folder that was never scanned', async () => {
    const store = await pageShowingFolder1({ saved: 'never scanned' })
    expect(store.resultsArea?.kind).toBe('none')

    await reconnect()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(store.resultsArea?.kind).toBe('none')
    expect(toastMessages()).toEqual([])
  })

  it('does the same when the tab is shown again', async () => {
    const store = await pageShowingFolder1()
    serverHasNoResults()

    showTab()

    await expectRowsCleared(store)
    expect(store.resultsGoneFolderId).toBe(1)
  })

  it('waits for Start Matching to end before clearing the rows', async () => {
    const store = await pageShowingFolder1()
    const search = await matchingHeld(store)
    serverHasNoResults()

    await reconnect()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(store.resultsReveal.revealing).toBe(false)
    expect(toastMessages()).toEqual([])

    search.resolve([])
    await expectRowsCleared(store)
  })

  // The server dropped the old results for a scan that only started: it has none yet, which is no
  // "results gone"
  it('keeps the rows of a replaced scan the server has no results for yet, after Start Matching', async () => {
    saveHistory([savedScan({ jobExternalId: 'old', status: 'done', itemCount: 1 })])
    const store = await pageShowingFolder1()
    const search = await matchingHeld(store)
    serverHasNoResults()

    jobChanges('old', 'Replaced')
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('replaced'))
    search.resolve([])
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(store.resultsReveal.revealText).toBeNull()
  })

  // Old scans of other browsers stay in the history after the clear: only a scan learnt anew asks the
  // server for the folder's results again, never the same ones heard twice
  it('asks the server once for a scan of another browser learnt after the rows were cleared', async () => {
    saveHistory([
      savedScan({
        jobExternalId: 'elsewhere-0',
        status: 'done',
        startedElsewhere: true,
        foundAtOpenActive: false,
        finishedAt: '2026-10-21T09:00:00Z',
        itemCount: 1,
      }),
    ])
    const store = await pageShowingFolder1()
    serverHasNoResults()
    await reconnect()
    await expectRowsCleared(store)
    await vi.advanceTimersByTimeAsync(REVEAL_MS)
    getSavedUnmatchedFiles.mockClear()
    const reveals = revealsPlayed(store)
    getUnmatchedJobs.mockResolvedValue([
      listedJob({ jobExternalId: 'elsewhere-2', completedAt: '2026-10-21T09:30:00Z' }),
    ])

    scanEnds('elsewhere-2')
    await vi.waitFor(() => expect(store.scanHistory).toHaveLength(2))
    await flushPromises()
    scanEnds('elsewhere-2')
    scanEnds('elsewhere-2')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1)
    expect(reveals).toEqual([])
  })

  it('clears the rows plainly in a hidden tab, and says so when the folder is seen again', async () => {
    const store = await pageShowingFolder1()
    hideTab()
    serverHasNoResults()

    await reconnect()

    await vi.waitFor(() => expect(paths(store)).toEqual([]))
    expect(store.resultsReveal.revealing).toBe(false)
    expect(store.resultsGoneFolderId).toBe(1)
    expect(toastMessages()).toEqual([])

    const reveals = revealsPlayed(store)
    showTab()
    await vi.waitFor(() => expect(reveals).toEqual([GONE_LINE]))
    expect(toastMessages()).toEqual([])
    // Told once
    showTab()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)
    await flushPromises()
    expect(reveals).toEqual([GONE_LINE])
  })

  it('says so when the page is shown again after it was left', async () => {
    const store = await pageShowingFolder1()
    store.setPageShown(false)
    serverHasNoResults()

    await reconnect()
    await vi.waitFor(() => expect(paths(store)).toEqual([]))
    expect(toastMessages()).toEqual([])

    store.setPageShown(true)

    await vi.waitFor(() => expect(store.resultsReveal.revealText).toBe(GONE_LINE))
    expect(toastMessages()).toEqual([])
  })

  it('asks again when the scan behind the rows expired, and clears them', async () => {
    saveHistory([savedScan({ status: 'done', finishedAt: SHOWN_AT, itemCount: 1 })])
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockClear()
    serverHasNoResults()

    jobChanges('job-1', 'Expired')

    await expectRowsCleared(store)
    expect(store.resultsGoneFolderId).toBe(1)
  })

  it('keeps the rows when the server has the same results', async () => {
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockClear()

    await reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(store.resultsReveal.revealing).toBe(false)
    expect(store.resultsGoneFolderId).toBeNull()
    expect(toastMessages()).toEqual([])
    // Asked once: the newer-results flow, which loads the folder again, was not started
    expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1)
  })

  it('shows the newer results through the newer-results flow when the server has some', async () => {
    const store = await pageShowingFolder1()
    savedResults('/srv/1/B.mp3', NEWER_AT)

    await reconnect()

    await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
    expect(store.resultsGoneFolderId).toBeNull()
    expect(store.resultsReveal.revealText).toBe(
      'Newer scan results from another browser: 1 unmatched file',
    )
    expect(toastMessages()).toEqual([])
  })

  it('does not ask while this browser scans the folder, and keeps the rows', async () => {
    const store = await pageShowingFolder1()
    nextJobExternalIds('own-1')
    serverSays(running)
    await store.triggerScan(1)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    // The server lists the scan it runs
    saveTask(savedScan({ jobExternalId: 'own-1', status: 'running' }))
    getSavedUnmatchedFiles.mockClear()
    serverHasNoResults()

    await reconnect()
    showTab()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(toastMessages()).toEqual([])
  })

  it('applies nothing when another folder was chosen while the server was asked', async () => {
    const store = await pageShowingFolder1()
    // Plain: nothing else would stop the change
    hideTab()
    getSavedUnmatchedFiles.mockClear()
    const answer = deferred<{ items: never[]; lastScannedAt: null }>()
    getSavedUnmatchedFiles.mockReturnValueOnce(answer.promise)

    await reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: SHOWN_AT })
    await store.initFromRootFolder(2)
    answer.resolve({ items: [], lastScannedAt: null })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(store.rootFolderId).toBe(2)
    expect(store.resultsGoneFolderId).toBeNull()
    expect(toastMessages()).toEqual([])
  })

  it('does nothing once the store is disposed while the server was asked', async () => {
    const store = await pageShowingFolder1()
    // Plain: nothing else would stop the change
    hideTab()
    getSavedUnmatchedFiles.mockClear()
    const answer = deferred<{ items: never[]; lastScannedAt: null }>()
    getSavedUnmatchedFiles.mockReturnValueOnce(answer.promise)
    await reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    ;(getActivePinia() as unknown as { _s: Map<string, { $dispose(): void }> })._s.forEach(
      (piniaStore) => piniaStore.$dispose(),
    )
    answer.resolve({ items: [], lastScannedAt: null })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(toastMessages()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the rows when this browser started scanning the folder while the server was asked', async () => {
    const store = await pageShowingFolder1()
    hideTab()
    getSavedUnmatchedFiles.mockClear()
    const answer = deferred<{ items: never[]; lastScannedAt: null }>()
    getSavedUnmatchedFiles.mockReturnValueOnce(answer.promise)
    await reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    nextJobExternalIds('own-1')
    serverSays(running)
    await store.triggerScan(1)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))

    answer.resolve({ items: [], lastScannedAt: null })
    await flushPromises()

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(store.resultsGoneFolderId).toBeNull()
  })

  it('asks once more when another moment came while the server was being asked', async () => {
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockClear()
    const firstAnswer = deferred<{ items: unknown[]; lastScannedAt: string }>()
    getSavedUnmatchedFiles.mockReturnValueOnce(firstAnswer.promise)
    await reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    // The server lost its results after the first question was asked
    serverHasNoResults()
    showTab()
    await flushPromises()
    expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1)

    firstAnswer.resolve({ items: [], lastScannedAt: SHOWN_AT })
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(2))
    await expectRowsCleared(store)
  })

  it('keeps the rows when the server cannot be asked', async () => {
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockRejectedValue(new Error('Network error'))

    await reconnect()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(toastMessages()).toEqual([])
  })
})
