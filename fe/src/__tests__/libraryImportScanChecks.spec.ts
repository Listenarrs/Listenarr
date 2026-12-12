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
import {
  deferred,
  disposeStores,
  getSavedUnmatchedFiles,
  getUnmatchedResults,
  getUnmatchedScanStatus,
  httpError,
  networkError,
  newStore,
  reconnect,
  resetHarness,
  saveHistory,
  savedScan,
  saveTask,
  savedTask,
  scanEnds,
  signalR,
} from './support/libraryImportScanHarness'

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

const FAKE_TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const
const LATER = '2099-01-01T00:00:00Z'

// A scan that ended done, of folder 1 unless said
const doneScan = (jobExternalId: string, extra: object = {}) =>
  savedScan({
    jobExternalId,
    status: 'done',
    finishedAt: '2026-10-21T10:42:00Z',
    itemCount: 3,
    ...extra,
  })

const answers = (status: string, extra: object = {}) => ({
  jobExternalId: 'job-a',
  status,
  ...extra,
})

describe('keeping the done Library Import scans in step with the server', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  describe('what the server answers about a done scan', () => {
    async function checkOne(answer: object | Error, extra: object = {}) {
      saveHistory([doneScan('job-a', extra)])
      if (answer instanceof Error) getUnmatchedScanStatus.mockRejectedValue(answer)
      else getUnmatchedScanStatus.mockResolvedValue(answer)
      const store = await newStore()
      store.checkScanResults()
      await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalledWith('job-a'))
      await vi.waitFor(() => expect(store.scanHistory[0]).toBeDefined())
      return store
    }

    it('keeps it done, with the time the server gave, when it still has it', async () => {
      const store = await checkOne(answers('Completed', { expiresAt: LATER }))

      await vi.waitFor(() => expect(store.scanHistory[0]?.expiresAt).toBe(LATER))
      expect(store.scanHistory[0]).toMatchObject({ status: 'done', itemCount: 3 })
      // Asking whether the results still exist does not download them
      expect(getUnmatchedResults).not.toHaveBeenCalled()
    })

    it('turns it replaced, with the scan that replaced it', async () => {
      const store = await checkOne(answers('Replaced', { replacedBy: 'newer-job' }))

      await vi.waitFor(() =>
        expect(store.scanHistory[0]).toMatchObject({ status: 'replaced', replacedBy: 'newer-job' }),
      )
    })

    it.each([
      ['Expired', {}, { status: 'expired' }],
      ['Canceled', {}, { status: 'canceled' }],
      ['Failed', { errorReason: 'scan-failed' }, { status: 'failed', errorReason: 'scan-failed' }],
    ])('turns it %s, as the server says', async (status, extra, expected) => {
      const store = await checkOne(answers(status, extra))

      await vi.waitFor(() => expect(store.scanHistory[0]).toMatchObject(expected))
    })

    it('turns it invalid when the server has no trace of it', async () => {
      const store = await checkOne(httpError(404))

      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('invalid'))
    })

    // Nothing is concluded from a server that did not answer
    it.each([
      ['no answer', networkError()],
      ['a 502', httpError(502)],
      ['a server error', httpError(500)],
    ])('keeps it done when the server gives %s', async (_, failure) => {
      const store = await checkOne(failure)
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(store.scanHistory[0]?.status).toBe('done')
    })

    // A job still running is no answer for a scan that is done: nothing concluded either
    it('keeps it done when the server says it is running', async () => {
      const store = await checkOne(answers('Processing'))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(store.scanHistory[0]?.status).toBe('done')
    })

    it('asks about a scan that found nothing as well: the server may have replaced it', async () => {
      const store = await checkOne(answers('Replaced', { replacedBy: 'newer-job' }), {
        itemCount: 0,
      })

      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('replaced'))
    })

    // Another tab ended it while the question was on its way: its ending stands
    it('leaves a scan another tab ended as that tab left it', async () => {
      saveTask(doneScan('job-a'))
      const status = deferred<{ jobExternalId: string; status: string }>()
      getUnmatchedScanStatus.mockReturnValue(status.promise)
      const store = await newStore()
      store.checkScanResults()
      await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalled())
      saveTask(doneScan('job-a', { status: 'replaced', replacedBy: 'newer' }))

      status.reject(httpError(404))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(savedTask()).toMatchObject({ jobExternalId: 'job-a', status: 'replaced' })
    })

    it('shows the folder again when the scan the server replaced belongs to the folder shown', async () => {
      saveTask(doneScan('job-a'))
      getUnmatchedScanStatus.mockResolvedValue(answers('Replaced', { replacedBy: 'newer-job' }))
      const store = await newStore()
      await store.initFromRootFolder(1)
      getSavedUnmatchedFiles.mockClear()

      store.checkScanResults()

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('replaced'))
      await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalledWith(1))
    })

    // A store disposed (the page gone, hot reload) while the server's answer is on its way
    it('writes nothing, and reloads no folder, when the store was disposed while it waited for the answer', async () => {
      saveTask(doneScan('job-a'))
      const status = deferred<{ jobExternalId: string; status: string; replacedBy: string }>()
      getUnmatchedScanStatus.mockReturnValue(status.promise)
      const store = await newStore()
      await store.initFromRootFolder(1)
      store.checkScanResults()
      await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalled())
      getSavedUnmatchedFiles.mockClear()

      store.$dispose()
      status.resolve({ jobExternalId: 'job-a', status: 'Replaced', replacedBy: 'newer-job' })
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(savedTask()).toMatchObject({ jobExternalId: 'job-a', status: 'done' })
      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
    })

    it('leaves the folder shown alone when the replaced scan was of another folder', async () => {
      saveTask(doneScan('job-a'))
      getUnmatchedScanStatus.mockResolvedValue(answers('Replaced', { replacedBy: 'newer-job' }))
      const store = await newStore()
      await store.initFromRootFolder(2)
      getSavedUnmatchedFiles.mockClear()

      store.checkScanResults()

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('replaced'))
      expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
    })
  })

  // A page that reads the current scan right after (Library Import's opening) must find the saved
  // one, and must not wait for the server's answers to its questions
  it('is settled once the saved scans are restored, without waiting for the server', async () => {
    // A browser grants the lock later, never in the same task
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, change: () => unknown) => {
          await new Promise((resolve) => setTimeout(resolve, 0))
          return change()
        },
      },
    })
    try {
      saveTask(doneScan('job-a'))
      getUnmatchedScanStatus.mockReturnValue(deferred<never>().promise)
      const store = await newStore()

      await store.checkScanResults()

      expect(store.scanTask?.jobExternalId).toBe('job-a')
      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('job-a')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  describe('when it asks', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    beforeEach(() =>
      getUnmatchedScanStatus.mockImplementation(async (jobExternalId: string) => ({
        jobExternalId,
        status: 'Completed',
        expiresAt: LATER,
      })),
    )

    // The server may have restarted, or another browser replaced the results, while the page was
    // closed, which no reconnection tells
    it('asks once at the page load about every done scan, even the older ones of a folder', async () => {
      saveTask(doneScan('job-new', { expiresAt: LATER }))
      saveHistory([
        doneScan('job-old', { expiresAt: LATER }),
        doneScan('job-b', { rootFolderId: 2 }),
      ])
      const store = await newStore()

      store.checkScanResults()
      // Library Import or Jobs opened later in the same page load: nothing more to ask
      store.checkScanResults()
      await settle()

      expect(getUnmatchedScanStatus.mock.calls.map(([id]) => id).sort()).toEqual([
        'job-b',
        'job-new',
        'job-old',
      ])
    })

    it('asks later only about a done scan whose expiry it does not know', async () => {
      saveHistory([doneScan('job-known', { expiresAt: LATER })])
      const store = await newStore()
      store.checkScanResults()
      await settle()
      getUnmatchedScanStatus.mockClear()
      // A scan another tab finished since: its expiry is not known yet
      saveTask(doneScan('job-new', { rootFolderId: 2 }))

      store.checkScanResults()
      await settle()

      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-new')
    })

    it('restores the saved scans before its first check, wherever it is called from first', async () => {
      saveHistory([doneScan('job-a', { expiresAt: LATER })])
      const store = await newStore()

      // The Jobs page checks before the app has restored anything
      store.checkScanResults()
      store.checkScanResults()
      await settle()

      expect(store.scanHistory.map((task) => task.jobExternalId)).toEqual(['job-a'])
      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
    })

    it.each(['failed', 'canceled', 'replaced', 'expired', 'invalid', 'running', 'queued'])(
      'never asks about a %s scan: it is final, or followed',
      async (status) => {
        saveHistory([savedScan({ jobExternalId: 'job-x', status })])
        // A followed scan is asked about by its follower: not a check's business
        const store = await newStore()
        getUnmatchedScanStatus.mockClear()

        store.checkScanResults()
        reconnect()
        scanEnds('job-elsewhere')
        await settle()

        expect(getUnmatchedScanStatus).not.toHaveBeenCalledWith('job-x')
      },
    )

    it('asks again about the done scans when SignalR reconnects (a restart)', async () => {
      saveHistory([
        doneScan('job-a', { expiresAt: LATER }),
        doneScan('job-gone', { status: 'expired' }),
      ])
      const store = await newStore()
      store.checkScanResults()
      await settle()
      getUnmatchedScanStatus.mockClear()

      reconnect()
      await settle()

      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
    })

    it('does not ask when SignalR connects for the first time', async () => {
      saveHistory([doneScan('job-a', { expiresAt: LATER })])
      const store = await newStore()
      store.checkScanResults()
      await settle()
      getUnmatchedScanStatus.mockClear()

      signalR.isConnected = true
      for (const handler of [...signalR.connected]) handler()
      await settle()

      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    // Any scan ending may have replaced the results of an older one, the page's own included
    it.each([
      ['a scan of this browser', 'job-b'],
      ['a scan it does not know', 'job-from-another-browser'],
    ])('asks when %s ends', async (_, endedJobExternalId) => {
      saveHistory([
        doneScan('job-a', { expiresAt: LATER }),
        doneScan('job-b', { status: 'canceled' }),
      ])
      const store = await newStore()
      store.checkScanResults()
      await settle()
      getUnmatchedScanStatus.mockClear()

      scanEnds(endedJobExternalId)
      await settle()

      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
    })

    it('listens once, however often the scans are restored', async () => {
      const store = await newStore()

      store.checkScanResults()
      store.checkScanResults()

      expect(signalR.connected.size).toBe(1)
      expect(signalR.scanComplete.size).toBe(1)
    })

    // A check or a start that comes after (a late mount, a lock queued before): nothing listens
    // again that nothing would remove
    it('listens to nothing once disposed, even when asked to check the scans', async () => {
      const store = await newStore()
      store.$dispose()

      store.checkScanResults()
      await store.triggerScan(1)
      await settle()

      expect(signalR.connected.size + signalR.disconnected.size + signalR.scanComplete.size).toBe(0)
    })
  })

  describe('at the time the server gave', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: [...FAKE_TIMERS] }))

    const soon = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString()

    it('asks when the results are due to expire, and not before', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(60) })])
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedScanStatus.mockClear()
      getUnmatchedScanStatus.mockResolvedValue(answers('Completed', { expiresAt: LATER }))

      await vi.advanceTimersByTimeAsync(59_000)
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1_000)

      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
    })

    // The time passing says nothing: the server may keep the results longer, or have lost them
    it('never concludes anything from the time alone', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(60) })])
      getUnmatchedScanStatus.mockRejectedValue(networkError())
      const store = await newStore()
      store.checkScanResults()

      await vi.advanceTimersByTimeAsync(120_000)

      expect(store.scanHistory[0]?.status).toBe('done')
    })

    it('turns the scan into what the server says at that time', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(60) })])
      getUnmatchedScanStatus.mockResolvedValueOnce(answers('Completed', { expiresAt: soon(60) }))
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)

      getUnmatchedScanStatus.mockResolvedValue(answers('Expired'))
      await vi.advanceTimersByTimeAsync(60_000)

      expect(store.scanHistory[0]?.status).toBe('expired')
    })

    // The server purges ended jobs now and then: it may still have the scan right at its time
    it('asks again a minute later when the server still has the scan past its time, not in a loop', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(60) })])
      getUnmatchedScanStatus.mockResolvedValue(answers('Completed', { expiresAt: soon(60) }))
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(59_000)
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1_000)

      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(3)
      expect(store.scanHistory[0]?.status).toBe('done')
    })

    it('waits for a time beyond what a browser timer can hold, without spinning', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(30 * 24 * 3600) })])
      // A browser fires a longer delay at once (it overflows), and the timer would spin
      const setTimer = vi.spyOn(globalThis, 'setTimeout')
      const store = await newStore()
      store.checkScanResults()

      await vi.advanceTimersByTimeAsync(60_000)

      const delays = setTimer.mock.calls.map(([, delay]) => delay ?? 0)
      expect(Math.max(...delays)).toBeLessThanOrEqual(2 ** 31 - 1)
      expect(getUnmatchedScanStatus).toHaveBeenCalledOnce()
    })

    it('still asks about the other scans when one has an unreadable time', async () => {
      saveHistory([
        doneScan('job-a', { expiresAt: 'not a date' }),
        doneScan('job-b', { rootFolderId: 2, expiresAt: soon(60) }),
      ])
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedScanStatus.mockClear()
      getUnmatchedScanStatus.mockResolvedValue(answers('Completed', { expiresAt: LATER }))

      await vi.advanceTimersByTimeAsync(60_000)

      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-b')
    })

    // Its timers were held back while it was hidden: the scans that came due are asked about
    it('asks about the scans whose time passed while the tab was hidden when it is shown again', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(60) })])
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedScanStatus.mockClear()
      getUnmatchedScanStatus.mockResolvedValue(answers('Expired'))

      // A hidden tab's timers are held back: the time passes without them
      vi.setSystemTime(Date.now() + 120_000)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)

      expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-a')
      expect(store.scanHistory[0]?.status).toBe('expired')
    })

    it('asks about no scan, when the tab is shown again, before its time', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(600) })])
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedScanStatus.mockClear()

      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)

      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('keeps the scan another tab started when a tab shown again asks about its own old scan', async () => {
      saveTask(doneScan('earlier', { expiresAt: soon(60) }))
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedScanStatus.mockClear()
      getUnmatchedScanStatus.mockResolvedValue(answers('Expired', { jobExternalId: 'earlier' }))

      // Another tab started a scan meanwhile: it is the current one when this tab is shown again
      saveTask(savedScan({ jobExternalId: 'job-2', rootFolderId: 2, status: 'starting' }))
      saveHistory([doneScan('earlier', { expiresAt: soon(60) })])
      vi.setSystemTime(Date.now() + 120_000)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)

      expect(savedTask()).toMatchObject({ jobExternalId: 'job-2' })
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2' })
      expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'earlier', status: 'expired' })
    })

    it('stops listening, and leaves no timer, once the store is disposed', async () => {
      saveHistory([doneScan('job-a', { expiresAt: soon(60) })])
      const removeListener = vi.spyOn(document, 'removeEventListener')
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)

      store.$dispose()

      expect(signalR.connected.size + signalR.disconnected.size + signalR.scanComplete.size).toBe(0)
      expect(removeListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
      expect(vi.getTimerCount()).toBe(0)
    })

    it('arms no timer once disposed, when a check answers late', async () => {
      saveHistory([doneScan('job-a')])
      const status = deferred<{ jobExternalId: string; status: string; expiresAt: string }>()
      getUnmatchedScanStatus.mockReturnValue(status.promise)
      const store = await newStore()
      store.checkScanResults()

      store.$dispose()
      status.resolve({ jobExternalId: 'job-a', status: 'Completed', expiresAt: soon(60) })
      for (let microtask = 0; microtask < 10; microtask += 1) await Promise.resolve()

      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
