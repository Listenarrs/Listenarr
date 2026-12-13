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
import { RESULTS_FADE_MS } from '@/stores/libraryImportResultsStaging'
import {
  deferred,
  disposeStores,
  getSavedUnmatchedFiles,
  getUnmatchedScanStatus,
  httpError,
  newStore,
  nextJobExternalIds,
  reconnect,
  resetHarness,
  running,
  saveHistory,
  savedScan,
  scanEnds,
  serverSays,
} from './support/libraryImportScanHarness'
import {
  hideTab,
  matchingHeld,
  NEWER_AT,
  pageShowingFolder1,
  paths,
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
  '@/services/signalr',
  async () => (await import('./support/libraryImportScanHarness')).signalRModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

const GONE_TOAST = 'The results of Folder 1 are no longer on the server'

// The server restarted (or the results expired): it has nothing for any folder
const serverHasNoResults = () =>
  getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })

// The tab's rows, once the fade is over
async function expectRowsCleared(store: Awaited<ReturnType<typeof newStore>>) {
  await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
  await vi.waitFor(() => expect(paths(store)).toEqual([]))
}

describe('rows shown while the server has no results for the folder', () => {
  beforeEach(() => {
    resetHarness()
    useToast().toasts.splice(0)
    // The page clock: the fade and its wait are driven by the test
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  it('fades the rows out, shows the panel and says so after a reconnection, in a tab that is seen', async () => {
    const store = await pageShowingFolder1()
    serverHasNoResults()

    reconnect()

    await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(toastMessages()).toEqual([])
    await expectRowsCleared(store)
    expect(store.refreshingResults).toBe(false)
    expect(store.resultsGoneFolderId).toBe(1)
    expect(toastMessages()).toEqual([GONE_TOAST])
  })

  // The scan's own state is enough to know the folder shows results: no rows needed
  it('says so after a reconnection when the folder shows that all its files are in the library', async () => {
    const store = await pageShowingFolder1({ saved: 'nothing found' })
    expect(paths(store)).toEqual([])
    expect(store.resultsArea?.kind).toBe('empty')
    serverHasNoResults()

    reconnect()

    await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
    await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('gone'))
    expect(toastMessages()).toEqual([GONE_TOAST])
  })

  it('says nothing after a reconnection for a folder that was never scanned', async () => {
    const store = await pageShowingFolder1({ saved: 'never scanned' })
    expect(store.resultsArea?.kind).toBe('none')

    reconnect()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

    expect(store.resultsArea?.kind).toBe('none')
    expect(toastMessages()).toEqual([])
  })

  it('does the same when the tab is shown again', async () => {
    const store = await pageShowingFolder1()
    serverHasNoResults()

    showTab()

    await expectRowsCleared(store)
    expect(store.resultsGoneFolderId).toBe(1)
    expect(toastMessages()).toEqual([GONE_TOAST])
  })

  it('waits for Start Matching to end before clearing the rows', async () => {
    const store = await pageShowingFolder1()
    const search = await matchingHeld(store)
    serverHasNoResults()

    reconnect()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(store.refreshingResults).toBe(false)
    expect(toastMessages()).toEqual([])

    search.resolve([])
    await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
    await expectRowsCleared(store)
    expect(toastMessages()).toEqual([GONE_TOAST])
  })

  it('clears the rows plainly in a hidden tab, and says so when the folder is seen again', async () => {
    const store = await pageShowingFolder1()
    hideTab()
    serverHasNoResults()

    reconnect()

    await vi.waitFor(() => expect(paths(store)).toEqual([]))
    expect(store.refreshingResults).toBe(false)
    expect(store.resultsGoneFolderId).toBe(1)
    expect(toastMessages()).toEqual([])

    showTab()
    await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
    await vi.waitFor(() => expect(toastMessages()).toEqual([GONE_TOAST]))
    // Told once
    showTab()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
    await flushPromises()
    expect(toastMessages()).toEqual([GONE_TOAST])
  })

  it('says so when the page is shown again after it was left', async () => {
    const store = await pageShowingFolder1()
    store.setPageShown(false)
    serverHasNoResults()

    reconnect()
    await vi.waitFor(() => expect(paths(store)).toEqual([]))
    expect(toastMessages()).toEqual([])

    store.setPageShown(true)
    await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

    await vi.waitFor(() => expect(toastMessages()).toEqual([GONE_TOAST]))
  })

  it('asks again when the scan behind the rows turns invalid, and clears them', async () => {
    saveHistory([
      savedScan({ status: 'done', finishedAt: SHOWN_AT, itemCount: 1, expiresAt: null }),
    ])
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockClear()
    serverHasNoResults()
    getUnmatchedScanStatus.mockRejectedValue(httpError(404))

    scanEnds('someone-else')

    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('invalid'))
    await expectRowsCleared(store)
    expect(store.resultsGoneFolderId).toBe(1)
    expect(toastMessages()).toEqual([GONE_TOAST])
  })

  it('keeps the rows when the server has the same results', async () => {
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockClear()

    reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    await flushPromises()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(store.refreshingResults).toBe(false)
    expect(store.resultsGoneFolderId).toBeNull()
    expect(toastMessages()).toEqual([])
    // Asked once: the newer-results flow, which loads the folder again, was not started
    expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1)
  })

  it('shows the newer results through the newer-results flow when the server has some', async () => {
    const store = await pageShowingFolder1()
    savedResults('/srv/1/B.mp3', NEWER_AT)

    reconnect()

    await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
    await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
    expect(store.resultsGoneFolderId).toBeNull()
    expect(toastMessages()).toEqual(['Newer scan results received for Folder 1'])
  })

  it('does not ask while this browser scans the folder, and keeps the rows', async () => {
    const store = await pageShowingFolder1()
    nextJobExternalIds('own-1')
    serverSays(running)
    await store.triggerScan(1)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    getSavedUnmatchedFiles.mockClear()
    serverHasNoResults()

    reconnect()
    showTab()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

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

    reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: SHOWN_AT })
    await store.initFromRootFolder(2)
    answer.resolve({ items: [], lastScannedAt: null })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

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
    reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    ;(getActivePinia() as unknown as { _s: Map<string, { $dispose(): void }> })._s.forEach(
      (piniaStore) => piniaStore.$dispose(),
    )
    answer.resolve({ items: [], lastScannedAt: null })
    await flushPromises()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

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
    reconnect()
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
    reconnect()
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1))
    // The server lost its results after the first question was asked
    serverHasNoResults()
    showTab()
    await flushPromises()
    expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1)

    firstAnswer.resolve({ items: [], lastScannedAt: SHOWN_AT })
    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(2))
    await expectRowsCleared(store)
    expect(toastMessages()).toEqual([GONE_TOAST])
  })

  it('keeps the rows when the server cannot be asked', async () => {
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockRejectedValue(new Error('Network error'))

    reconnect()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    expect(toastMessages()).toEqual([])
  })
})
