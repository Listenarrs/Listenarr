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
  disposeStores,
  getSavedUnmatchedFiles,
  getUnmatchedScanStatus,
  jobChanges,
  newStore,
  resetHarness,
  saveHistory,
  savedScan,
  saveTask,
  savedTask,
  scanEnds,
  serverSays,
  signalR,
} from './support/libraryImportScanHarness'
import {
  NEWER_AT,
  pageShowingFolder1,
  paths,
  revealOff,
  revealOn,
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

// A scan that ended done, of folder 1 unless said
const doneScan = (jobExternalId: string, extra: object = {}) =>
  savedScan({
    jobExternalId,
    status: 'done',
    finishedAt: SHOWN_AT,
    itemCount: 1,
    ...extra,
  })

describe('a done Library Import scan the server says changed', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  async function storeWith(...scans: object[]) {
    saveHistory(scans)
    const store = await newStore()
    store.checkScanResults()
    await flushPromises()
    getUnmatchedScanStatus.mockClear()
    return store
  }

  it('turns replaced, with the scan that replaced it, without asking the server', async () => {
    const store = await storeWith(doneScan('job-a'))

    jobChanges('job-a', 'Replaced', 'job-newer')

    await vi.waitFor(() =>
      expect(store.scanHistory[0]).toMatchObject({ status: 'replaced', replacedBy: 'job-newer' }),
    )
    expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
  })

  it('turns expired', async () => {
    const store = await storeWith(doneScan('job-a'))

    jobChanges('job-a', 'Expired')

    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('expired'))
  })

  it('does the same to the current scan, and saves it for the other tabs', async () => {
    saveTask(doneScan('job-a'))
    const store = await newStore()
    store.checkScanResults()
    await flushPromises()

    jobChanges('job-a', 'Expired')

    await vi.waitFor(() => expect(savedTask()).toMatchObject({ status: 'expired' }))
    expect(store.scanTask?.status).toBe('expired')
  })

  it('does the same to a done scan another browser ran', async () => {
    const store = await storeWith(doneScan('job-a', { startedElsewhere: true }))

    jobChanges('job-a', 'Replaced', 'job-newer')

    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('replaced'))
  })

  it.each(['failed', 'canceled', 'running'])(
    'leaves a %s scan to its own state',
    async (status) => {
      const store = await storeWith(savedScan({ jobExternalId: 'job-a', status }))

      jobChanges('job-a', 'Expired')
      await flushPromises()

      expect(store.scanHistory[0]?.status).toBe(status)
    },
  )

  it('ignores a status it does not know of a job, as a done scan stays done', async () => {
    const store = await storeWith(doneScan('job-a'))

    for (const heard of signalR.jobChanged)
      heard({ jobExternalId: 'job-a', status: 'Completed' } as never)
    await flushPromises()

    expect(store.scanHistory[0]?.status).toBe('done')
  })

  // The server completes a job, a newer start replaces it, and the two events are not ordered: the
  // page may hear Replaced before the end of a scan it still follows
  describe('when Replaced arrives before the end event of a scan being followed', () => {
    it.each([
      ['its own scan', {}],
      ['a scan another browser ran', { startedElsewhere: true }],
    ])('ends %s as the server says, once', async (_, extra) => {
      const followed = savedScan({ jobExternalId: 'job-a', status: 'running', ...extra })
      if (extra.startedElsewhere) saveHistory([followed])
      else saveTask(followed)
      const store = await newStore()
      store.checkScanResults()
      await flushPromises()

      jobChanges('job-a', 'Replaced', 'job-newer')
      await flushPromises()
      expect([store.scanTask, ...store.scanHistory].map((scan) => scan?.status)).toContain(
        'running',
      )
      serverSays((jobExternalId) => ({
        jobExternalId,
        status: 'Replaced',
        replacedBy: 'job-newer',
        items: [],
      }))
      scanEnds('job-a')

      await vi.waitFor(() =>
        expect(
          [store.scanTask, ...store.scanHistory].find((scan) => scan?.jobExternalId === 'job-a'),
        ).toMatchObject({ status: 'replaced', replacedBy: 'job-newer' }),
      )
      const entries = [store.scanTask, ...store.scanHistory].filter(
        (scan) => scan?.jobExternalId === 'job-a',
      )
      expect(entries).toHaveLength(1)
    })
  })

  it('ignores a job the page does not have', async () => {
    const store = await storeWith(doneScan('job-a'))

    jobChanges('job-unknown', 'Expired')
    await flushPromises()

    expect(store.scanHistory.map((scan) => scan.status)).toEqual(['done'])
  })

  it('leaves a scan another tab ended as that tab left it, and asks the server for the folder shown', async () => {
    saveHistory([doneScan('job-a')])
    const store = await pageShowingFolder1()
    getSavedUnmatchedFiles.mockClear()
    // Saved by another tab, the page not told by a storage event
    saveHistory([doneScan('job-a', { status: 'invalid' })])

    jobChanges('job-a', 'Expired')
    await flushPromises()

    expect(store.scanHistory[0]?.status).toBe('invalid')
    expect(getSavedUnmatchedFiles).toHaveBeenCalledWith(1)
  })

  it('listens once however often the scans are restored, and stops once disposed', async () => {
    const store = await newStore()

    store.checkScanResults()
    store.checkScanResults()
    expect(signalR.jobChanged.size).toBe(1)

    store.$dispose()
    expect(signalR.jobChanged.size).toBe(0)
  })

  it('writes nothing once the store was disposed', async () => {
    saveTask(doneScan('job-a'))
    const store = await newStore()
    store.checkScanResults()
    await flushPromises()
    const [heard] = [...signalR.jobChanged]

    store.$dispose()
    heard?.({ jobExternalId: 'job-a', status: 'Expired' })
    await flushPromises()

    expect(savedTask()).toMatchObject({ status: 'done' })
  })

  describe('and the results area of the folder shown', () => {
    beforeEach(() => {
      revealOn()
      useToast().toasts.splice(0)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })
    afterEach(revealOff)

    it('clears the rows, shows the panel and says so when the scan behind them expired', async () => {
      saveHistory([doneScan('job-a')])
      const store = await pageShowingFolder1()
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })

      jobChanges('job-a', 'Expired')

      await vi.waitFor(() => expect(paths(store)).toEqual([]))
      expect(store.resultsGoneFolderId).toBe(1)
      expect(store.resultsReveal.revealText).toBe(
        'Results no longer available: the server no longer has them',
      )
      expect(store.resultsReveal.revealTone).toBe('warning')
      expect(toastMessages()).toEqual([])
    })

    it('shows the newer results when the scan behind the rows was replaced', async () => {
      saveHistory([doneScan('job-a')])
      const store = await pageShowingFolder1()
      savedResults('/srv/1/B.mp3', NEWER_AT)

      jobChanges('job-a', 'Replaced', 'job-newer')

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(store.resultsReveal.revealText).toBe(
        'Newer scan results from another browser: 1 unmatched file',
      )
      expect(toastMessages()).toEqual([])
    })
  })

  it('leaves the folder shown alone when the scan was of another folder', async () => {
    const store = await storeWith(doneScan('job-a', { rootFolderId: 2 }))
    await store.initFromRootFolder(1)
    getSavedUnmatchedFiles.mockClear()

    jobChanges('job-a', 'Replaced', 'job-newer')

    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('replaced'))
    expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
  })
})
