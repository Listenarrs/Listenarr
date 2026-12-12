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
import { getActivePinia } from 'pinia'
import {
  cancelUnmatchedScan,
  completed,
  deferred,
  disposeStores,
  getUnmatchedResults,
  getSavedUnmatchedFiles,
  getUnmatchedScanStatus,
  httpError,
  newStore,
  nextJobExternalIds,
  otherTabSaved,
  reconnect,
  resetHarness,
  savedScan,
  saveHistory,
  saveTask,
  savedTask,
  scanUnmatchedFiles,
  serverSays,
  twoTabs,
  unmatchedFile,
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

const FAKE_TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] as const

describe('canceling a Library Import scan', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  // Scan is blocked, and the folder says nothing yet: only the server's answer says how it ended
  it('is canceling, saved before the request goes out, until the server answers', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    const cancel = deferred<{ status: string }>()
    cancelUnmatchedScan.mockReturnValueOnce(cancel.promise)

    const canceling = store.cancelScan()
    await vi.waitFor(() => expect(cancelUnmatchedScan).toHaveBeenCalledExactlyOnceWith('job-1'))

    expect(store.scanTask?.status).toBe('canceling')
    expect(savedTask()).toMatchObject({ jobExternalId: 'job-1', status: 'canceling' })
    expect(store.scanTaskActive).toBe(true)
    cancel.resolve({ status: 'Canceled' })
    await canceling
    expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
    expect(store.scanTaskActive).toBe(false)
  })

  it('blocks Scan while the cancel is not answered, whichever folder', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    cancelUnmatchedScan.mockReturnValueOnce(new Promise(() => undefined))
    void store.cancelScan()
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('canceling'))

    await expect(store.triggerScan(1)).resolves.toBe(false)
    await expect(store.triggerScan(2)).resolves.toBe(false)

    expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
  })

  it('starts a scan of another folder once the cancel is answered, and ignores the late answer of the first', async () => {
    const store = await newStore()
    const lateStatus = deferred<{ jobExternalId: string; status: string }>()
    getUnmatchedScanStatus.mockImplementation((jobExternalId: string) =>
      jobExternalId === 'job-1'
        ? lateStatus.promise
        : Promise.resolve({ jobExternalId, status: 'Completed' }),
    )
    getUnmatchedResults.mockImplementation(async (jobExternalId: string) =>
      completed(jobExternalId, '/srv/2/B.mp3'),
    )
    await store.triggerScan(1)

    await store.cancelScan()
    await store.triggerScan(2)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
    lateStatus.resolve({ jobExternalId: 'job-1', status: 'Completed' })
    await flushPromises()

    expect(store.scanTask).toMatchObject({ rootFolderId: 2, jobExternalId: 'job-2', itemCount: 1 })
    expect(store.scanHistory[0]).toMatchObject({ jobExternalId: 'job-1', status: 'canceled' })
    expect(Object.keys(store.items)).toEqual(['/srv/2/B.mp3'])
  })

  it('says it was canceled instead of the previous results, and ignores a late end', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/Saved.mp3')] })

    await store.cancelScan()

    expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
    expect(Object.keys(store.items)).toEqual([])
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(store.scanTask?.status).toBe('canceled')
  })

  // The cancel is on its way, or refused and waiting for the next check: asking again sends nothing
  it('sends nothing more when asked to cancel a scan that is already canceling', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS] })
    const store = await newStore()
    await store.triggerScan(1)
    cancelUnmatchedScan.mockRejectedValueOnce(httpError(403))
    await store.cancelScan()

    await store.cancelScan()

    expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
    expect(store.scanTask?.status).toBe('canceling')
  })

  it('sends one cancel at a time for a scan, whoever asks', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    const cancel = deferred<{ status: string }>()
    cancelUnmatchedScan.mockReturnValue(cancel.promise)
    const canceling = store.cancelScan()
    await vi.waitFor(() => expect(cancelUnmatchedScan).toHaveBeenCalledOnce())

    store.checkScanResults()
    await flushPromises()

    expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
    cancel.resolve({ status: 'Canceled' })
    await canceling
  })

  // Another tab ended it meanwhile: its ending stands
  it('leaves a scan another tab ended while the cancel was on its way as that tab left it', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    const cancel = deferred<{ status: string }>()
    cancelUnmatchedScan.mockReturnValue(cancel.promise)
    const canceling = store.cancelScan()
    await vi.waitFor(() => expect(cancelUnmatchedScan).toHaveBeenCalledOnce())
    saveTask(savedScan({ status: 'done', finishedAt: '2026-10-21T10:42:00Z', itemCount: 2 }))

    cancel.resolve({ status: 'Canceled' })
    await canceling

    expect(savedTask()).toMatchObject({ jobExternalId: 'job-1', status: 'done' })
  })

  // A scan of the history is not the current one: its results are never written as the current
  // scan's
  it('does not write the results of a canceling scan of the history to the current scan', async () => {
    saveTask(savedScan({ jobExternalId: 'current', rootFolderId: 2, status: 'running' }))
    saveHistory([savedScan({ jobExternalId: 'older', status: 'canceling' })])
    cancelUnmatchedScan.mockResolvedValue({ jobExternalId: 'older', status: 'Completed' })
    getUnmatchedResults.mockResolvedValue(completed('older', '/srv/1/A.mp3'))
    const store = await newStore()

    store.checkScanResults()
    await vi.waitFor(() => expect(cancelUnmatchedScan).toHaveBeenCalledWith('older'))
    await flushPromises()

    expect(store.scanTask).toMatchObject({ jobExternalId: 'current', status: 'running' })
    expect(Object.keys(store.items)).toEqual([])
  })

  // Any answer, however it turned out, ends the waiting: the next cancel is sent again soon
  it('waits the shortest time again for the next cancel once the server answered one', async () => {
    vi.useFakeTimers({ toFake: [...FAKE_TIMERS] })
    const store = await newStore()
    await store.triggerScan(1)
    cancelUnmatchedScan
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce({ status: 'Canceled' })
    await store.cancelScan()
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.scanTask?.status).toBe('canceled')
    await store.triggerScan(1)
    cancelUnmatchedScan.mockRejectedValue(httpError(503))
    await store.cancelScan()
    cancelUnmatchedScan.mockClear()

    await vi.advanceTimersByTimeAsync(5_000)

    expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
  })

  describe('when the server had already ended the scan it is asked to cancel', () => {
    async function cancelAScanTheServerEnded(serverStatus: string, results: unknown) {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockResolvedValue({ jobExternalId: 'job-1', status: serverStatus })
      getUnmatchedResults.mockResolvedValue(results)

      await store.cancelScan()
      return store
    }

    it('shows its results when it had finished', async () => {
      const store = await cancelAScanTheServerEnded('Completed', completed('job-1', '/srv/1/A.mp3'))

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

    // The newer scan of the folder replaced it, or its hour passed, before the cancel arrived
    it.each([
      ['Replaced', 'replaced'],
      ['Expired', 'expired'],
    ])('is %s when the server says so', async (serverStatus, status) => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockResolvedValue({ jobExternalId: 'job-1', status: serverStatus })

      await store.cancelScan()

      expect(store.scanTask?.status).toBe(status)
    })

    // A store disposed (the page gone, hot reload) while the results are on their way
    it('writes nothing when the store was disposed while it read how the canceled scan ended', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockResolvedValue({ jobExternalId: 'job-1', status: 'Completed' })
      const results = deferred<unknown>()
      getUnmatchedResults.mockReturnValue(results.promise)
      const canceling = store.cancelScan()
      await vi.waitFor(() => expect(getUnmatchedResults).toHaveBeenCalled())

      store.$dispose()
      results.resolve(completed('job-1', '/srv/1/A.mp3'))
      await canceling

      expect(savedTask()).toMatchObject({ jobExternalId: 'job-1', status: 'canceling' })
    })

    // Completed when the cancel answered, dropped before the results were read: they say so
    it('takes the state the results say when the cancel said Completed and they say Replaced', async () => {
      const store = await cancelAScanTheServerEnded('Completed', {
        jobExternalId: 'job-1',
        status: 'Replaced',
        replacedBy: 'newer-job',
        items: [],
      })

      expect(store.scanTask).toMatchObject({ status: 'replaced', replacedBy: 'newer-job' })
      expect(store.scanTask?.itemCount).toBeNull()
    })

    // Nothing to show of a scan that completed when its results cannot be fetched: it stays
    // canceling, and the cancel is sent again, which will read them
    it('stays canceling when the results of a scan it had finished cannot be fetched yet', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockResolvedValue({ jobExternalId: 'job-1', status: 'Completed' })
      getUnmatchedResults.mockRejectedValueOnce(httpError(502))

      await store.cancelScan()
      expect(store.scanTask?.status).toBe('canceling')
      getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))
      store.checkScanResults()

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
    })
  })

  describe('when the server does not answer the cancel', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: [...FAKE_TIMERS] }))

    it('stays canceling when the server cannot be reached', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockRejectedValue(new Error('Network error'))

      await store.cancelScan()

      expect(store.scanTask?.status).toBe('canceling')
      expect(store.scanTaskActive).toBe(true)
    })

    // Refused (signed out, forbidden, a server error): sending it again at once would only be
    // refused again; it goes at the next check (a page opened, a reconnection, the sign-in)
    it.each([401, 403, 500])(
      'keeps a cancel the server refused (%s) canceling, and sends it at the next check',
      async (refusal) => {
        const store = await newStore()
        await store.triggerScan(1)
        cancelUnmatchedScan.mockRejectedValueOnce(httpError(refusal))

        await store.cancelScan()
        await vi.advanceTimersByTimeAsync(120_000)
        expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
        expect(store.scanTask?.status).toBe('canceling')

        store.checkScanResults()
        await vi.advanceTimersByTimeAsync(0)

        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
        expect(store.scanTask?.status).toBe('canceled')
      },
    )

    // The server busy or unreachable: sent again, less and less often, until it answers
    it.each([408, 429, 502, 503, 504])(
      'sends a cancel that got a %s again, waiting longer each time',
      async (busy) => {
        const store = await newStore()
        await store.triggerScan(1)
        cancelUnmatchedScan.mockRejectedValue(httpError(busy))

        await store.cancelScan()
        await vi.advanceTimersByTimeAsync(5_000)
        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(9_000)
        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(3)
        await vi.advanceTimersByTimeAsync(30_000)
        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(4)
        expect(store.scanTask?.status).toBe('canceling')
      },
    )

    // A refusal is an answer: the next wait after it starts again from the shortest one
    it('waits the shortest time again after a refusal', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan
        .mockRejectedValueOnce(httpError(503))
        .mockRejectedValueOnce(httpError(503))
        .mockRejectedValueOnce(httpError(403))
        .mockRejectedValueOnce(httpError(503))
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

    it.each(['a reconnection', 'the tab shown again'])(
      'sends a refused cancel again on %s',
      async (reason) => {
        const store = await newStore()
        await store.triggerScan(1)
        cancelUnmatchedScan.mockRejectedValueOnce(httpError(401))
        await store.cancelScan()
        expect(store.scanTask?.status).toBe('canceling')

        if (reason === 'a reconnection') reconnect()
        else document.dispatchEvent(new Event('visibilitychange'))

        await vi.advanceTimersByTimeAsync(0)
        expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
        expect(store.scanTask?.status).toBe('canceled')
      },
    )

    // An error of the page's own (an answer it can't read) is no reason to send it again
    it('does not send a cancel again after an error of its own', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockRejectedValue(new TypeError('Cannot read properties of null'))

      await store.cancelScan()
      await vi.advanceTimersByTimeAsync(120_000)

      expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
    })

    // A hidden tab sends nothing; shown again, it sends what is still waiting for an answer
    it('holds the resend while the tab is hidden, and sends it once shown', async () => {
      const store = await newStore()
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
      expect(store.scanTask?.status).toBe('canceled')
    })

    it('sends a cancel that got no answer again in a few seconds, until the server answers it', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockRejectedValueOnce(httpError(502))
      await store.cancelScan()

      await vi.advanceTimersByTimeAsync(5_000)

      expect(cancelUnmatchedScan).toHaveBeenCalledTimes(2)
      expect(store.scanTask?.status).toBe('canceled')
    })

    it('sends the cancel an earlier page left canceling when the scans are restored', async () => {
      saveTask(savedScan({ status: 'canceling' }))
      const store = await newStore()

      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)

      expect(cancelUnmatchedScan).toHaveBeenCalledExactlyOnceWith('job-1')
      expect(store.scanTask?.status).toBe('canceled')
    })

    it('leaves no retry timer once the store is disposed', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      cancelUnmatchedScan.mockRejectedValueOnce(new Error('Network error'))
      await store.cancelScan()
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1)

      store.$dispose()

      expect(vi.getTimerCount()).toBe(0)
    })
  })

  // The server keeps a cancel that arrives before its start, and refuses that start (409 ended)
  describe('a scan canceled while its start is on its way', () => {
    it('is canceled by the server’s answer to the cancel, whatever the start answers', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string; outcome: string }>()
      scanUnmatchedFiles.mockReturnValueOnce(start.promise)

      const scan = store.triggerScan(1)
      await store.cancelScan()
      start.resolve({ jobExternalId: 'job-1', outcome: 'started' })
      await scan
      await flushPromises()

      expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
      expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('sends the cancel of a scan canceled while starting, once', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string; outcome: string }>()
      scanUnmatchedFiles.mockReturnValue(start.promise)

      const scan = store.triggerScan(1)
      await store.cancelScan()
      start.resolve({ jobExternalId: 'job-1', outcome: 'started' })
      await scan
      await flushPromises()

      expect(cancelUnmatchedScan).toHaveBeenCalledTimes(1)
    })

    // The start the server refuses (it has the cancel) does not change a scan that is canceling:
    // the answer to its cancel decides
    it('stays canceling when the refused start comes before the answer to the cancel', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string; outcome: string }>()
      scanUnmatchedFiles.mockReturnValueOnce(start.promise)
      cancelUnmatchedScan.mockRejectedValueOnce(new Error('Network error'))

      const scan = store.triggerScan(1)
      await store.cancelScan()
      start.reject(
        httpError(409, {
          code: 'unmatched_scan_job_ended',
          status: 'Canceled',
          jobExternalId: 'job-1',
        }),
      )
      await scan

      expect(store.scanTask?.status).toBe('canceling')
    })

    // Canceled while its start got no answer: the start is asked about, or sent again, no more
    it('stops asking about the start of a scan once it is canceled', async () => {
      vi.useFakeTimers({ toFake: [...FAKE_TIMERS] })
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(new Error('Network error'))

      await store.triggerScan(1)
      await store.cancelScan()
      await vi.advanceTimersByTimeAsync(30_000)

      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('is canceled on the server when canceled while it is sent again after a reload', async () => {
      saveTask(savedScan({ status: 'starting', jobExternalId: 'uuid-picked', startTries: 0 }))
      const store = await newStore()
      getUnmatchedScanStatus.mockRejectedValue(httpError(404))
      const start = deferred<{ jobExternalId: string; outcome: string }>()
      scanUnmatchedFiles.mockReturnValue(start.promise)

      store.checkScanResults()
      await vi.waitFor(() => expect(scanUnmatchedFiles).toHaveBeenCalled())
      await store.cancelScan()
      start.resolve({ jobExternalId: 'uuid-picked', outcome: 'started' })
      await flushPromises()

      expect(cancelUnmatchedScan.mock.calls).toEqual([['uuid-picked']])
      expect(store.scanTask?.status).toBe('canceled')
    })
  })

  // The scan a start joined is another browser's job: this page's own start made none
  describe('a scan the page joined and still waits on', () => {
    const joinedWaiting = () =>
      savedScan({
        jobExternalId: 'other-job',
        ownJobExternalId: 'uuid-picked',
        joined: true,
        status: 'running',
        waitingForUser: {
          reason: 'joined',
          blockedBy: { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:30:00Z' },
        },
      })

    it('is canceled here at once, without any request: nothing of the page’s to cancel', async () => {
      saveTask(joinedWaiting())
      const store = await newStore()
      store.checkScanResults()

      await store.cancelScan()

      expect(cancelUnmatchedScan).not.toHaveBeenCalled()
      expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason: 'canceled-here' })
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      // Its own start will not go out: the id made at the click is not kept on the ended scan
      expect(store.scanTask?.ownJobExternalId).toBeUndefined()
      expect(savedTask()?.ownJobExternalId).toBeUndefined()
      expect(store.scanTaskActive).toBe(false)
    })

    // Once the user chose to follow it, canceling it is canceling the other browser's scan
    it('cancels the joined scan on the server once the user no longer waits on it', async () => {
      saveTask({ ...joinedWaiting(), waitingForUser: undefined })
      const store = await newStore()
      store.checkScanResults()

      await store.cancelScan()

      expect(cancelUnmatchedScan).toHaveBeenCalledExactlyOnceWith('other-job')
    })
  })

  it('cancels nothing when asked to cancel a scan that is no longer the current one', async () => {
    const store = await newStore()
    await store.triggerScan(1)

    await store.cancelScan('an-earlier-scan')

    expect(cancelUnmatchedScan).not.toHaveBeenCalled()
    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
  })

  it('leaves a scan that already ended as it ended when asked to cancel it', async () => {
    const store = await newStore()
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    await store.triggerScan(1)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))

    await store.cancelScan()

    expect(cancelUnmatchedScan).not.toHaveBeenCalled()
    expect(store.scanTask?.status).toBe('done')
  })

  // Erased, its cancel would never be sent again: the server could run the scan the user canceled
  it('erases a canceled scan only once the server answered its cancel', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    const cancel = deferred<{ status: string }>()
    cancelUnmatchedScan.mockReturnValueOnce(cancel.promise)

    const canceling = store.cancelScan()
    await store.deleteScans(['job-1'])
    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'canceling' })

    cancel.resolve({ status: 'Canceled' })
    await canceling
    await store.deleteScans(['job-1'])
    expect(store.scanTask).toBeNull()
  })

  it('keeps a scan whose cancel is unanswered when asked to erase it from the history', async () => {
    saveHistory([savedScan({ jobExternalId: 'old-0', status: 'canceling' })])
    cancelUnmatchedScan.mockReturnValue(new Promise(() => undefined))
    const store = await newStore()
    store.checkScanResults()

    await store.deleteScans(['old-0'])

    expect(store.scanHistory.map((task) => task.jobExternalId)).toEqual(['old-0'])
  })

  it('does not reload the folder when a cancel answers after another scan took its place', async () => {
    const store = await newStore()
    nextJobExternalIds('job-1')
    await store.triggerScan(1)
    const cancel = deferred<{ status: string }>()
    cancelUnmatchedScan.mockReturnValue(cancel.promise)
    const canceling = store.cancelScan()
    saveTask(savedScan({ jobExternalId: 'job-2', status: 'running' }))
    getSavedUnmatchedFiles.mockClear()

    cancel.resolve({ status: 'Canceled' })
    await canceling

    expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
    expect(savedTask()).toMatchObject({ jobExternalId: 'job-2', status: 'running' })
  })

  describe('shared by every tab of the browser', () => {
    const tabs: Array<{ $dispose(): void }> = []
    afterEach(() => {
      for (const tab of tabs.splice(0)) tab.$dispose()
    })

    it('shows a tab the scan another tab is canceling, and ends it there when answered', async () => {
      const { firstTab, secondTab } = await twoTabs()
      tabs.push(firstTab, secondTab)
      await firstTab.triggerScan(1)
      otherTabSaved()
      const cancel = deferred<{ status: string }>()
      cancelUnmatchedScan.mockReturnValueOnce(cancel.promise)

      const canceling = firstTab.cancelScan()
      otherTabSaved()
      expect(secondTab.scanTask?.status).toBe('canceling')
      cancel.resolve({ status: 'Canceled' })
      await canceling
      otherTabSaved()

      // Canceled in this browser: by the user here, whichever tab
      expect(secondTab.scanTask).toMatchObject({
        jobExternalId: 'job-1',
        status: 'canceled',
        errorReason: 'canceled-here',
      })
      expect(cancelUnmatchedScan).toHaveBeenCalledOnce()
    })

    // A tab hears the scan end before it hears the other tab is canceling it: the cancel decides
    it('says a scan another tab of this browser canceled was canceled here', async () => {
      const { firstTab, secondTab } = await twoTabs()
      tabs.push(firstTab, secondTab)
      await firstTab.triggerScan(1)
      otherTabSaved()

      await secondTab.cancelScan()
      // No storage event yet in the first tab: its follower hears the end first
      serverSays((jobExternalId) => ({ jobExternalId, status: 'Canceled', items: [] }))
      const { scanEnds } = await import('./support/libraryImportScanHarness')
      scanEnds('job-1')

      await vi.waitFor(() => expect(firstTab.scanTask?.status).toBe('canceled'))
      expect(firstTab.scanTask?.errorReason).toBe('canceled-here')
    })

    // A cancel the server answers "it had completed": the scan turns done in the tab that canceled
    // it, and every other tab showing its folder loads its results too
    it('loads the results in a tab that saw the scan canceling when the server says it completed', async () => {
      const { firstTab, secondTab } = await twoTabs()
      tabs.push(firstTab, secondTab)
      await secondTab.initFromRootFolder(1)
      await firstTab.triggerScan(1)
      otherTabSaved()
      const cancel = deferred<{ status: string }>()
      cancelUnmatchedScan.mockReturnValueOnce(cancel.promise)
      const canceling = firstTab.cancelScan()
      otherTabSaved()
      expect(secondTab.scanTask?.status).toBe('canceling')

      getUnmatchedResults.mockResolvedValue(completed('job-1', '/srv/1/A.mp3'))
      getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile('/srv/1/A.mp3')] })
      cancel.resolve({ status: 'Completed' })
      await canceling
      otherTabSaved()

      expect(secondTab.scanTask?.status).toBe('done')
      await vi.waitFor(() => expect(Object.keys(secondTab.items)).toEqual(['/srv/1/A.mp3']))
    })

    it('keeps a scan another tab canceled while this tab started it', async () => {
      const { firstTab, secondTab } = await twoTabs()
      tabs.push(firstTab, secondTab)
      const start = deferred<{ jobExternalId: string; outcome: string }>()
      scanUnmatchedFiles.mockReturnValue(start.promise)

      const firstClick = firstTab.triggerScan(1)
      await secondTab.cancelScan()
      otherTabSaved()
      start.resolve({ jobExternalId: 'job-1', outcome: 'started' })
      await firstClick
      await flushPromises()

      expect(firstTab.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'canceled' })
      expect(savedTask()).toMatchObject({ status: 'canceled' })
      // Its cancel, answered, is final: nothing more to send
      expect(cancelUnmatchedScan).toHaveBeenCalledExactlyOnceWith('job-1')
    })
  })
})
