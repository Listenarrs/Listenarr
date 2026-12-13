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
import { useAuthStore } from '@/stores/auth'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { SCAN_POLL_INTERVAL_MS, SCAN_ROUND_INTERVAL_MS } from '@/utils/libraryImportScanTask'
import {
  deferred,
  disposeStores,
  getUnmatchedJobs,
  getUnmatchedScanStatus,
  httpError,
  networkError,
  newStore,
  resetHarness,
  saveHistory,
  savedScan,
  signalR,
  saveTask,
} from './support/libraryImportScanHarness'
import { hideTab, showTab } from './support/libraryImportNewerResultsHelpers'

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

const doneScan = (jobExternalId: string, extra: object = {}) =>
  savedScan({
    jobExternalId,
    status: 'done',
    finishedAt: '2026-10-21T10:42:00Z',
    itemCount: 1,
    ...extra,
  })

const listedJob = (jobExternalId: string, extra: object = {}) => ({
  jobExternalId,
  rootFolderPath: '/srv/1',
  status: 'Completed',
  enqueuedAt: '2026-10-21T10:41:00Z',
  completedAt: '2026-10-21T10:42:00Z',
  itemCount: 1,
  ...extra,
})

// The page waits one interval of its page clock
const oneRound = () => vi.advanceTimersByTimeAsync(SCAN_ROUND_INTERVAL_MS)

// The safety net under the server's events: the page lists the jobs the server holds every 30 s while
// the tab is visible, and asks about the done scans it does not hold any more
describe('the round the Library Import scans make every 30 seconds', () => {
  beforeEach(() => {
    resetHarness()
    useRootFoldersStore().folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
  })
  afterEach(() => {
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  async function storeWith(...scans: object[]) {
    saveHistory(scans)
    const store = await newStore()
    store.checkScanResults()
    await flushPromises()
    getUnmatchedJobs.mockClear()
    getUnmatchedScanStatus.mockClear()
    return store
  }

  it('asks nothing before the interval is over', async () => {
    await storeWith(doneScan('job-a'))

    await vi.advanceTimersByTimeAsync(SCAN_ROUND_INTERVAL_MS - 1)

    expect(getUnmatchedJobs).not.toHaveBeenCalled()
  })

  it('finds a done scan the server dropped, with no event sent', async () => {
    getUnmatchedScanStatus.mockResolvedValue({
      jobExternalId: 'job-a',
      status: 'Replaced',
      replacedBy: 'job-newer',
    })
    const store = await storeWith(doneScan('job-a'))

    await oneRound()

    expect(getUnmatchedJobs).toHaveBeenCalledOnce()
    await vi.waitFor(() =>
      expect(store.scanHistory[0]).toMatchObject({ status: 'replaced', replacedBy: 'job-newer' }),
    )
  })

  it('turns a done scan the server has no trace of invalid', async () => {
    getUnmatchedScanStatus.mockRejectedValue(httpError(404))
    const store = await storeWith(doneScan('job-a'))

    await oneRound()

    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('invalid'))
  })

  it('asks nothing about a done scan the server still lists', async () => {
    getUnmatchedJobs.mockResolvedValue([listedJob('job-a')])
    const store = await storeWith(doneScan('job-a'))

    await oneRound()

    expect(getUnmatchedJobs).toHaveBeenCalledOnce()
    expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    expect(store.scanHistory[0]?.status).toBe('done')
  })

  it('asks about every done scan when the server lists no job at all', async () => {
    getUnmatchedJobs.mockResolvedValue([])
    await storeWith(doneScan('job-a'), doneScan('job-b'))

    await oneRound()

    await vi.waitFor(() =>
      expect(getUnmatchedScanStatus.mock.calls.map(([id]) => id).sort()).toEqual([
        'job-a',
        'job-b',
      ]),
    )
  })

  it('lists the job of another browser it did not know, without any event', async () => {
    getUnmatchedJobs.mockResolvedValue([listedJob('job-elsewhere')])
    const store = await storeWith()

    await oneRound()

    await vi.waitFor(() =>
      expect(store.scanHistory[0]).toMatchObject({
        jobExternalId: 'job-elsewhere',
        startedElsewhere: true,
      }),
    )
  })

  it('concludes nothing from a list the server could not give', async () => {
    getUnmatchedJobs.mockRejectedValue(networkError())
    const store = await storeWith(doneScan('job-a'))

    await oneRound()

    expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    expect(store.scanHistory[0]?.status).toBe('done')
  })

  // The server says when a scan expires (its event): the page has no timer of its own for it
  it('never asks about a scan at its expiry time, however the clock goes', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    })
    const expiresAt = new Date(Date.now() + 45_000).toISOString()
    getUnmatchedJobs.mockResolvedValue([listedJob('job-a', { expiresAt })])
    const store = await storeWith(doneScan('job-a'))

    await vi.advanceTimersByTimeAsync(44_000)
    // Past the time the server gave, between two rounds
    await vi.advanceTimersByTimeAsync(2_000)

    expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    expect(store.scanHistory[0]?.status).toBe('done')
  })

  it('asks again every interval', async () => {
    await storeWith(doneScan('job-a'))

    await oneRound()
    await oneRound()
    await oneRound()

    expect(getUnmatchedJobs).toHaveBeenCalledTimes(3)
  })

  it('makes one round at a time, even when the server is slow', async () => {
    const list = deferred<never[]>()
    getUnmatchedJobs.mockReturnValue(list.promise)
    await storeWith(doneScan('job-a'))

    await oneRound()
    await oneRound()
    expect(getUnmatchedJobs).toHaveBeenCalledOnce()

    list.resolve([])
    await flushPromises()
    await oneRound()

    expect(getUnmatchedJobs).toHaveBeenCalledTimes(2)
  })

  describe('while the tab is hidden', () => {
    it('asks nothing, then makes a round at once when it is shown again', async () => {
      await storeWith(doneScan('job-a'))
      hideTab()

      await oneRound()
      await oneRound()
      expect(getUnmatchedJobs).not.toHaveBeenCalled()
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()

      showTab()
      await flushPromises()

      expect(getUnmatchedJobs).toHaveBeenCalledOnce()
      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
    })
  })

  describe('when the user logs out of the app', () => {
    async function signedInStore(...scans: object[]) {
      useAuthStore().user = { authenticated: true }
      return storeWith(...scans)
    }

    it('makes no round, follows no job and keeps no listener, then starts again at the next login', async () => {
      saveTask(savedScan({ jobExternalId: 'own-1', status: 'running' }))
      await signedInStore(
        doneScan('job-a'),
        savedScan({ jobExternalId: 'theirs-1', status: 'running', startedElsewhere: true }),
      )
      await vi.advanceTimersByTimeAsync(SCAN_POLL_INTERVAL_MS)
      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('own-1')
      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('theirs-1')

      useAuthStore().user = { authenticated: false }
      getUnmatchedJobs.mockClear()
      getUnmatchedScanStatus.mockClear()
      await oneRound()
      await oneRound()

      expect(getUnmatchedJobs).not.toHaveBeenCalled()
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      expect(signalR.jobChanged.size).toBe(0)
      expect(signalR.connected.size).toBe(0)

      useAuthStore().user = { authenticated: true }
      await flushPromises()
      await oneRound()

      expect(getUnmatchedJobs).toHaveBeenCalled()
      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('own-1')
      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('theirs-1')
      expect(signalR.jobChanged.size).toBe(1)
    })
  })

  describe('when the store is disposed', () => {
    it('leaves no timer, and makes no round', async () => {
      const store = await storeWith(doneScan('job-a'))
      expect(vi.getTimerCount()).toBeGreaterThan(0)

      store.$dispose()
      await oneRound()

      expect(vi.getTimerCount()).toBe(0)
      expect(getUnmatchedJobs).not.toHaveBeenCalled()
    })

    it('asks about no scan when it was disposed while the list was on its way', async () => {
      const list = deferred<never[]>()
      getUnmatchedJobs.mockReturnValue(list.promise)
      const store = await storeWith(doneScan('job-a'))
      await oneRound()

      store.$dispose()
      list.resolve([])
      await flushPromises()

      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('starts no round before the scans were restored', async () => {
      await newStore()

      await oneRound()

      expect(getUnmatchedJobs).not.toHaveBeenCalled()
      expect(signalR.connected.size).toBe(0)
    })
  })
})
