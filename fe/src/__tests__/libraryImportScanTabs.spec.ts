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
import { flushPromises } from '@vue/test-utils'
import { createPinia, getActivePinia } from 'pinia'
import {
  cancelUnmatchedScan,
  completed,
  deferred,
  disposeStores,
  failUnmatchedScan,
  getSavedUnmatchedFiles,
  getUnmatchedScanStatus,
  networkError,
  newStore,
  otherTabSaved,
  resetHarness,
  running,
  saveHistory,
  saveTask,
  savedScan,
  savedTask,
  scanEnds,
  scanUnmatchedFiles,
  serverSays,
  signalR,
  twoTabs,
  unmatchedFile,
} from './support/libraryImportScanHarness'
import {
  NEWER_AT,
  pageShowingFolder1,
  paths,
  savedResults,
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

const FAKE_TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const
// The listeners of a store that follows nothing: its own, for the scans ending
const STORE_LISTENERS = 1

// Every tab of the browser shares the scans (localStorage): a tab hears another one's changes
// through the browser's storage event, which a test sends by hand
describe('the Library Import scans shared by every tab of the browser', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  const tabs: Array<{ $dispose(): void }> = []
  afterEach(() => {
    for (const tab of tabs.splice(0)) tab.$dispose()
  })

  it('follows in a tab the scan another tab started, and stops following it where it ended', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    await firstTab.triggerScan(1)
    otherTabSaved()
    expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
    // The store's own listener, and a follower in each tab
    expect(signalR.scanComplete.size).toBe(2 * STORE_LISTENERS + 2)

    // It ended in the first tab: the second one has nothing left to follow
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    scanEnds('job-1')
    await vi.waitFor(() => expect(firstTab.scanTask?.status).toBe('done'))
    otherTabSaved()

    expect(secondTab.scanTask?.status).toBe('done')
    expect(signalR.scanComplete.size).toBe(2 * STORE_LISTENERS)
  })

  // The server's state is for the cancel of the tab that sent it to say: no tab follows meanwhile
  it('stops following in a tab the scan another tab is canceling', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    await firstTab.triggerScan(1)
    otherTabSaved()
    expect(signalR.scanComplete.size).toBe(2 * STORE_LISTENERS + 2)

    saveTask({ ...savedTask(), status: 'canceling' })
    otherTabSaved()

    expect(secondTab.scanTask?.status).toBe('canceling')
    expect(signalR.scanComplete.size).toBe(2 * STORE_LISTENERS)
  })

  it('shows in a tab the scan another tab saw end, with its results', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    await firstTab.triggerScan(1)
    otherTabSaved()
    await secondTab.initFromRootFolder(1)
    getSavedUnmatchedFiles.mockResolvedValue({
      items: [unmatchedFile('/srv/1/A.mp3')],
      lastScannedAt: '2026-10-21T10:42:00Z',
    })

    // What the first tab saved when the scan ended there
    saveTask({ ...savedTask(), status: 'done', finishedAt: '2026-10-21T10:42:00Z', itemCount: 1 })
    otherTabSaved()

    expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'done' })
    await vi.waitFor(() => expect(Object.keys(secondTab.items)).toEqual(['/srv/1/A.mp3']))
  })

  // This tab missed the steps in between (it was hidden): it sees another scan of its folder
  // already done, and shows its results
  it('loads the results of a scan of its folder another tab started and finished meanwhile', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    serverSays((jobExternalId) => completed(jobExternalId, `/srv/1/${jobExternalId}.mp3`))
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

  it('shows its results in a tab showing the folder when another tab ended the current scan done', async () => {
    saveTask(savedScan({ status: 'running' }))
    const store = await newStore()
    store.checkScanResults()
    await store.initFromRootFolder(1)
    getSavedUnmatchedFiles.mockClear()
    getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/A.mp3')] })

    saveTask(savedScan({ status: 'done', itemCount: 1, finishedAt: '2026-10-21T10:42:00Z' }))
    otherTabSaved()

    expect(getSavedUnmatchedFiles).toHaveBeenCalledWith(1)
  })

  // Both tabs ask the server about the done scan, and only the first to take the lock sees it turn
  // replaced: the other finds it replaced already, and still shows the folder's older rows
  it('reloads the folder in every tab showing it when the server says its scan was replaced', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    await firstTab.triggerScan(1)
    otherTabSaved()
    await vi.waitFor(() => expect(secondTab.scanTask?.status).toBe('done'))
    await firstTab.initFromRootFolder(1)
    await secondTab.initFromRootFolder(1)
    getSavedUnmatchedFiles.mockClear()

    serverSays((jobExternalId) => ({
      jobExternalId,
      status: 'Replaced',
      replacedBy: 'newer-job',
      items: [],
    }))
    scanEnds('newer-job')

    await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(2))
  })

  // Both tabs follow the scan of the other browser and hear it end; the first to take the lock saves
  // it done, the other finds it done already and must still show the folder's new rows
  it('shows the results of a scan another browser ran when another tab saved it done', async () => {
    const elsewhereScan = savedScan({
      jobExternalId: 'elsewhere-1',
      status: 'running',
      startedElsewhere: true,
    })
    saveHistory([elsewhereScan])
    const store = await pageShowingFolder1()
    savedResults('/srv/1/B.mp3', NEWER_AT)

    saveHistory([{ ...elsewhereScan, status: 'done', finishedAt: NEWER_AT, itemCount: 1 }])
    otherTabSaved()

    await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
  })

  // Both tabs are told, and only the first to take the lock sees the done scan turn: the other finds
  // it ended already, and must still ask the server for the folder's results
  it.each(['expired', 'invalid'])(
    'clears the rows in a tab showing the folder when another tab found the scan behind them %s',
    async (status) => {
      const doneScan = savedScan({ jobExternalId: 'old', status: 'done', itemCount: 1 })
      saveHistory([doneScan])
      const store = await pageShowingFolder1()
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })

      saveHistory([{ ...doneScan, status }])
      otherTabSaved()

      await vi.waitFor(() => expect(paths(store)).toEqual([]))
    },
  )

  // The other tab learnt the scan already done (a reconnection listed it): this tab never saw it run
  it('shows the results of a scan another browser ran when another tab learnt it already done', async () => {
    const store = await pageShowingFolder1()
    savedResults('/srv/1/B.mp3', NEWER_AT)

    saveHistory([
      savedScan({
        jobExternalId: 'elsewhere-1',
        status: 'done',
        startedElsewhere: true,
        finishedAt: NEWER_AT,
        itemCount: 1,
      }),
    ])
    otherTabSaved()

    await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
  })

  it('leaves the rows alone for a scan another tab found when its page opened', async () => {
    const store = await pageShowingFolder1()
    savedResults('/srv/1/B.mp3', NEWER_AT)

    saveHistory([
      savedScan({
        jobExternalId: 'elsewhere-1',
        status: 'done',
        startedElsewhere: true,
        foundAtOpenActive: false,
        finishedAt: NEWER_AT,
        itemCount: 1,
      }),
    ])
    otherTabSaved()
    await flushPromises()

    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
  })

  // A writer saves the current scan, then the history: a storage event may reach this tab between
  // the two writes, and this tab reads the new current scan next to the old history
  it('shows nothing lost and asks nothing when it reads another tab’s two writes one at a time', async () => {
    const doneScan = savedScan({ jobExternalId: 'old', status: 'done', itemCount: 1 })
    saveTask(doneScan)
    const store = await pageShowingFolder1()
    getUnmatchedScanStatus.mockClear()

    saveTask(
      savedScan({ jobExternalId: 'newer', status: 'running', startedAt: '2026-10-21T11:00:00Z' }),
    )
    otherTabSaved()
    saveHistory([doneScan])
    otherTabSaved()
    await flushPromises()

    expect(store.scanTask?.jobExternalId).toBe('newer')
    expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual(['old'])
    expect(getUnmatchedScanStatus).not.toHaveBeenCalledWith('old')
    expect(paths(store)).toEqual(['/srv/1/A.mp3'])
  })

  // The tab that started the new scan heard the older one replaced: this tab shows the folder's rows
  // while that scan runs, and does not reload them (the server dropped them, Start Matching goes on)
  it('keeps the rows shown when another tab replaced the folder’s done scan by a scan that runs', async () => {
    const doneScan = savedScan({ jobExternalId: 'old', status: 'done', itemCount: 1 })
    saveHistory([doneScan])
    const store = await newStore()
    await store.checkScanResults()
    await store.initFromRootFolder(1)
    getSavedUnmatchedFiles.mockClear()

    saveTask(savedScan({ jobExternalId: 'job-2', status: 'running' }))
    saveHistory([{ ...doneScan, status: 'replaced', replacedBy: 'job-2' }])
    otherTabSaved()
    await flushPromises()

    expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'old', status: 'replaced' })
    expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
  })

  it('follows the scan another tab made current, and no longer the one it followed', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    await firstTab.triggerScan(1)
    otherTabSaved()
    getUnmatchedScanStatus.mockClear()

    // The other tab canceled job-1 and started job-2 (of another folder)
    saveTask(savedScan({ jobExternalId: 'job-2', rootFolderId: 2, status: 'running' }))
    otherTabSaved()
    await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalledWith('job-2'))
    getUnmatchedScanStatus.mockClear()
    scanEnds('job-1')
    await flushPromises()

    expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-2' })
    expect(getUnmatchedScanStatus).not.toHaveBeenCalledWith('job-1')
  })

  // Not a scan to follow: nothing of the one it followed is asked about
  it('stops following the scan it followed when another scan that is not followed took its place', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    await firstTab.triggerScan(1)
    otherTabSaved()

    saveTask(savedScan({ jobExternalId: 'job-2', rootFolderId: 2, status: 'done', itemCount: 1 }))
    otherTabSaved()
    getUnmatchedScanStatus.mockClear()
    scanEnds('job-1')
    await flushPromises()

    expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-2' })
    expect(getUnmatchedScanStatus).not.toHaveBeenCalledWith('job-1')
  })

  it('picks up a scan another tab left starting (closed while its start was on its way)', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS] })
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(secondTab)
    scanUnmatchedFiles.mockReturnValueOnce(new Promise(() => undefined))
    void firstTab.triggerScan(1)
    await vi.advanceTimersByTimeAsync(0)
    firstTab.$dispose()
    otherTabSaved()
    expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'starting' })

    await vi.advanceTimersByTimeAsync(5_000)

    expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
  })

  // Every tab waits for the same slot: the tries are the scan's, saved, so one tab asks per slot and
  // the scan gives up after 5 tries in a row, not after 5 asked by all the tabs together
  it('counts one try per slot when two tabs wait on the same unanswered start', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS] })
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    scanUnmatchedFiles.mockRejectedValue(networkError())
    getUnmatchedScanStatus.mockRejectedValue(networkError())
    await firstTab.triggerScan(1)
    otherTabSaved()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(getUnmatchedScanStatus).toHaveBeenCalledOnce()
    expect(savedTask()).toMatchObject({ status: 'starting', startTries: 2 })
    await vi.advanceTimersByTimeAsync(15_000)

    // One start, four questions
    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(4)
    expect(savedTask()).toMatchObject({ status: 'failed', errorReason: 'start-unanswered' })
    expect(failUnmatchedScan).toHaveBeenCalledOnce()
  })

  // The question of one tab is still on its way when the other tab's wait ends: that is no slot
  it('asks once for a slot while the question of the tab that asked is still unanswered', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS] })
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    scanUnmatchedFiles.mockRejectedValue(networkError())
    const question = deferred<never>()
    getUnmatchedScanStatus.mockReturnValue(question.promise)
    await firstTab.triggerScan(1)
    otherTabSaved()

    await vi.advanceTimersByTimeAsync(5_000)

    expect(getUnmatchedScanStatus).toHaveBeenCalledOnce()
    question.reject(networkError())
    await vi.advanceTimersByTimeAsync(0)
    expect(savedTask()).toMatchObject({ status: 'starting', startTries: 2 })
  })

  it('follows a scan once when its start is answered in another tab while this tab asks about it', async () => {
    saveTask(savedScan({ jobExternalId: 'job-s', status: 'starting', startTries: 0 }))
    const status = deferred<{ jobExternalId: string; status: string }>()
    getUnmatchedScanStatus.mockReturnValueOnce(status.promise)
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const tab = useLibraryImportStore(createPinia())
    tabs.push(tab)
    tab.checkScanResults()
    await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalledOnce())
    saveTask(savedScan({ jobExternalId: 'job-s', status: 'running' }))
    otherTabSaved()

    status.resolve({ jobExternalId: 'job-s', status: 'Processing' })
    await flushPromises()

    expect(tab.scanTask?.status).toBe('running')
    // The store's own listener, and one follower
    expect(signalR.scanComplete.size).toBe(STORE_LISTENERS + 1)
  })

  // One click goes first: the second one sees its scan, starting, and follows it
  it('starts one scan when two tabs click Scan on a folder at once', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    const start = deferred<{ jobExternalId: string; outcome: string }>()
    scanUnmatchedFiles.mockReturnValue(start.promise)

    const firstClick = firstTab.triggerScan(1)
    const secondClick = secondTab.triggerScan(1)
    start.resolve({ jobExternalId: 'job-1', outcome: 'started' })
    await Promise.all([firstClick, secondClick])

    expect(scanUnmatchedFiles).toHaveBeenCalledExactlyOnceWith(1, 'job-1')
    expect(secondTab.scanTask?.jobExternalId).toBe('job-1')
  })

  it('sends no start from a tab on the folder another tab scans, and follows that scan', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    await firstTab.triggerScan(1)

    // No storage event yet: the click reads the shared scans first
    await secondTab.triggerScan(1)

    expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    expect(secondTab.scanTask).toMatchObject({ jobExternalId: 'job-1', rootFolderId: 1 })
  })

  // One scan at a time for the whole browser: another tab's Scan of another folder starts nothing
  // while this scan runs
  it('starts no scan of another folder in a tab while another tab scans', async () => {
    const { firstTab, secondTab } = await twoTabs()
    tabs.push(firstTab, secondTab)
    await firstTab.triggerScan(1)

    await secondTab.triggerScan(2)

    expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    expect(cancelUnmatchedScan).not.toHaveBeenCalled()
  })

  // The follower's answer waits for the lock: what another tab did meanwhile stands
  describe('what a follower heard while its change waited for the lock', () => {
    async function heldLock() {
      const { withScanStateLock } = await import('@/utils/libraryImportScanStorage')
      const held = deferred<void>()
      const holding = withScanStateLock(() => held.promise)
      return {
        release: async () => {
          held.resolve()
          await holding
          await flushPromises()
        },
      }
    }

    it('follows a scan once while its end waits for the lock', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      const lock = await heldLock()
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalled())
      const asked = getUnmatchedScanStatus.mock.calls.length

      scanEnds('job-1')
      await flushPromises()
      otherTabSaved()
      await flushPromises()
      await lock.release()

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      expect(getUnmatchedScanStatus.mock.calls.length - asked).toBe(1)
    })

    it('does not write what it heard to another scan that took its place meanwhile', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      const lock = await heldLock()
      serverSays((jobExternalId) =>
        jobExternalId === 'job-1'
          ? completed(jobExternalId, '/srv/1/A.mp3')
          : running(jobExternalId),
      )

      scanEnds('job-1')
      await flushPromises()
      saveTask(savedScan({ jobExternalId: 'job-2', rootFolderId: 2, status: 'running' }))
      await lock.release()

      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'running' })
      expect(savedTask()).toMatchObject({ jobExternalId: 'job-2', status: 'running' })
    })

    it('does not write what it heard to a scan another tab is canceling meanwhile', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      const lock = await heldLock()
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))

      scanEnds('job-1')
      await flushPromises()
      saveTask(savedScan({ jobExternalId: 'job-1', status: 'canceling' }))
      await lock.release()

      expect(savedTask()).toMatchObject({ jobExternalId: 'job-1', status: 'canceling' })
    })
  })
})
