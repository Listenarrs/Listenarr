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
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import { SCAN_POLL_INTERVAL_MS } from '@/utils/libraryImportScanTask'
import {
  completed,
  disposeStores,
  getUnmatchedResults,
  getUnmatchedScanStatus,
  httpError,
  newStore,
  queued,
  resetHarness,
  running,
  savedScan,
  saveTask,
  savedTask,
  scanEnds,
  serverSays,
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

describe('a followed Library Import scan shows what the server says', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  it('is queued while the server says it waits behind another job', async () => {
    serverSays(queued)
    const store = await newStore()

    await store.triggerScan(1)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

    expect(store.scanTaskActive).toBe(true)
  })

  it('goes from queued to running when the server says its turn came', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    serverSays(queued)
    const store = await newStore()
    await store.triggerScan(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.scanTask?.status).toBe('queued')

    serverSays(running)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(store.scanTask?.status).toBe('running')
  })

  // An event can be lost while SignalR looks connected: the page asks every 5 seconds anyway
  it('asks the status every 5 seconds even while SignalR is connected', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const { signalR } = await import('./support/libraryImportScanHarness')
    signalR.isConnected = true
    const store = await newStore()
    await store.triggerScan(1)
    await vi.advanceTimersByTimeAsync(0)
    getUnmatchedScanStatus.mockClear()

    await vi.advanceTimersByTimeAsync(15_000)

    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(3)
    expect(getUnmatchedResults).not.toHaveBeenCalled()
  })

  // The scan's end waits for the lock another tab holds, and the page is closed meanwhile
  it('writes nothing of a scan end that was waiting for the lock once the store was disposed', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalled())
    let release!: () => void
    const held = withScanStateLock(() => new Promise<void>((resolve) => (release = resolve)))
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    scanEnds('job-1')
    await vi.waitFor(() => expect(getUnmatchedResults).toHaveBeenCalled())
    await flushPromises()

    store.$dispose()
    release()
    await held
    await flushPromises()

    expect(savedTask()).toMatchObject({ status: 'running' })
  })

  it('asks at once when its end event arrives', async () => {
    const store = await newStore()
    await store.triggerScan(1)
    await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalled())

    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    scanEnds('job-1')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
  })

  it('takes the results of a completed scan once', async () => {
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    const store = await newStore()

    await store.triggerScan(1)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))

    expect(store.scanTask).toMatchObject({
      itemCount: 1,
      error: null,
    })
    expect(Object.keys(store.items)).toEqual(['/srv/1/A.mp3'])
    expect(getUnmatchedResults).toHaveBeenCalledTimes(1)
  })

  it('ends failed, with the server’s reason, when the server says it failed', async () => {
    serverSays((jobExternalId) => ({
      jobExternalId,
      status: 'Failed',
      error: 'The root folder is unavailable.',
      errorReason: 'folder-changed',
      items: [],
    }))
    const store = await newStore()

    await store.triggerScan(1)

    await vi.waitFor(() =>
      expect(store.scanTask).toMatchObject({
        status: 'failed',
        error: 'The root folder is unavailable.',
        errorReason: 'folder-changed',
      }),
    )
    expect(store.scanTaskActive).toBe(false)
  })

  // Canceled by someone else: this browser's own cancel would be canceling, not followed
  it('ends canceled from another browser when the server says it was canceled', async () => {
    serverSays((jobExternalId) => ({ jobExternalId, status: 'Canceled', items: [] }))
    const store = await newStore()

    await store.triggerScan(1)

    await vi.waitFor(() =>
      expect(store.scanTask).toMatchObject({
        status: 'canceled',
        errorReason: 'canceled-elsewhere',
      }),
    )
  })

  it.each([
    ['Replaced', { replacedBy: 'newer-job' }, { status: 'replaced', replacedBy: 'newer-job' }],
    ['Expired', {}, { status: 'expired' }],
  ])('turns the scan into what the server says when it is %s', async (status, more, expected) => {
    serverSays((jobExternalId) => ({ jobExternalId, status, items: [], ...more }))
    const store = await newStore()

    await store.triggerScan(1)

    await vi.waitFor(() => expect(store.scanTask).toMatchObject(expected))
    expect(store.scanTaskActive).toBe(false)
  })

  // The status and the results are two requests: the server can drop the job between them, and the
  // results then say so (no rows) instead of answering 404
  it.each([
    ['Replaced', { replacedBy: 'newer-job' }, { status: 'replaced', replacedBy: 'newer-job' }],
    ['Expired', {}, { status: 'expired' }],
    ['Canceled', {}, { status: 'canceled' }],
    [
      'Failed',
      { errorReason: 'folder-changed' },
      { status: 'failed', errorReason: 'folder-changed' },
    ],
  ])(
    'takes the state its results say when they say %s after the status said Completed',
    async (status, more, expected) => {
      getUnmatchedScanStatus.mockImplementation(async (jobExternalId: string) => ({
        jobExternalId,
        status: 'Completed',
      }))
      getUnmatchedResults.mockImplementation(async (jobExternalId: string) => ({
        jobExternalId,
        status,
        items: [],
        ...more,
      }))
      const store = await newStore()

      await store.triggerScan(1)

      await vi.waitFor(() => expect(store.scanTask).toMatchObject(expected))
      expect(store.scanTask?.itemCount).toBeNull()
    },
  )

  it('turns the scan invalid when the server has no trace of it any more', async () => {
    getUnmatchedScanStatus.mockRejectedValue(httpError(404))
    const store = await newStore()

    await store.triggerScan(1)

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('invalid'))
    expect(store.scanTaskActive).toBe(false)
  })

  it('goes on asking after an error until the server answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    getUnmatchedScanStatus.mockRejectedValueOnce(httpError(502))
    const store = await newStore()
    await store.triggerScan(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(store.scanTask?.status).toBe('running')

    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    await vi.advanceTimersByTimeAsync(5_000)

    expect(store.scanTask?.status).toBe('done')
  })

  // Its rows can't be built from the answer: the scan ends failed, not done without rows
  it.each([
    ['an item that is not a row', [null]],
    ['no items at all', undefined],
  ])('ends failed when the results of a completed scan have %s', async (_, items) => {
    serverSays((jobExternalId) => ({ jobExternalId, status: 'Completed', items }))
    const store = await newStore()

    await store.triggerScan(1)

    await vi.waitFor(() =>
      expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'scan-failed' }),
    )
  })

  // A scan reloaded as running or queued is followed again, from the status
  it.each(['running', 'queued'])('follows a saved %s scan after a reload', async (status) => {
    saveTask(savedScan({ status }))
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    const store = await newStore()

    store.checkScanResults()

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
    expect(savedTask()).toMatchObject({ status: 'done' })
  })

  describe('once the store is disposed', () => {
    // The page is gone: a follower left polling would write into a scan another tab follows
    it('stops asking the server about the scan it followed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      const store = await newStore()
      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(SCAN_POLL_INTERVAL_MS)
      expect(getUnmatchedScanStatus).toHaveBeenCalled()
      store.$dispose()
      getUnmatchedScanStatus.mockClear()

      await vi.advanceTimersByTimeAsync(SCAN_POLL_INTERVAL_MS * 3)

      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    })

    // An answer the page can't read, heard just as the store goes: the scan is not ended failed by a
    // page that is gone, the tab that follows it now reads the answer itself
    it('does not end the scan failed over an answer it could not read', async () => {
      const store = await newStore()
      await store.triggerScan(1)
      serverSays((jobExternalId) => ({ jobExternalId, status: 'Completed', items: [null] }))
      vi.stubGlobal('navigator', {
        ...navigator,
        locks: {
          request: async (_name: string, change: () => unknown) => {
            try {
              return await change()
            } catch (unreadable) {
              store.$dispose()
              throw unreadable
            }
          },
        },
      })
      try {
        scanEnds('job-1')
        await vi.waitFor(() => expect(getUnmatchedResults).toHaveBeenCalled())
        await flushPromises()

        expect(savedTask()).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })
})
