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
  disposeStores,
  getUnmatchedJobs,
  getUnmatchedScanStatus,
  HISTORY_KEY,
  jobStarts,
  newStore,
  queued,
  resetHarness,
  running,
  saveHistory,
  savedScan,
  saveTask,
  savedTask,
  serverSays,
  signalR,
} from './support/libraryImportScanHarness'
import {
  hideTab,
  listedJob,
  pageShowingFolder1,
  showTab,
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

describe('a scan another browser starts, as the server tells it', () => {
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

  it('lists a job this browser does not know as running at once, with the time it was enqueued', async () => {
    const store = await pageShowingFolder1()

    jobStarts('elsewhere-1', 'Processing')

    await vi.waitFor(() =>
      expect(store.scanHistory[0]).toMatchObject({
        jobExternalId: 'elsewhere-1',
        rootFolderId: 1,
        status: 'running',
        startedAt: '2026-10-21T10:01:00Z',
        startedElsewhere: true,
      }),
    )
    // Not this browser's current scan, and it does not block its Scan
    expect(store.scanTask).toBeNull()
    expect(store.scanTaskActive).toBe(false)
  })

  it('follows it to its end, without waiting for the job list', async () => {
    const store = await pageShowingFolder1()

    jobStarts('elsewhere-1', 'Processing')
    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
    await vi.advanceTimersByTimeAsync(5_000)

    expect(getUnmatchedScanStatus).toHaveBeenCalledWith('elsewhere-1')
    expect(getUnmatchedJobs).not.toHaveBeenCalled()
  })

  it('lists a queued job as queued', async () => {
    const store = await pageShowingFolder1()
    serverSays(queued)

    jobStarts('elsewhere-1', 'Queued', {
      blockedBy: { rootFolderPath: '/srv/2', startedAt: '2026-10-21T10:00:30Z' },
    })

    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('queued'))
  })

  it('moves a job it knows from queued to running, without listing it twice', async () => {
    const store = await pageShowingFolder1()
    serverSays(queued)
    jobStarts('elsewhere-1', 'Queued')
    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('queued'))

    jobStarts('elsewhere-1', 'Processing')

    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
    expect(store.scanHistory).toHaveLength(1)
  })

  it('keeps a queued job queued when its Queued event comes twice', async () => {
    const store = await pageShowingFolder1()
    // The follower is held: only the events say what the job is
    getUnmatchedScanStatus.mockReturnValue(new Promise(() => undefined))
    jobStarts('elsewhere-1', 'Queued')
    await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('queued'))

    jobStarts('elsewhere-1', 'Queued')
    await flushPromises()

    expect(store.scanHistory.map((scan) => scan.status)).toEqual(['queued'])
  })

  it('does not list a job twice when the job list and the event both bring it', async () => {
    getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing', completedAt: null })])
    const store = await pageShowingFolder1()
    await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))

    jobStarts('elsewhere-1', 'Processing')
    await flushPromises()

    expect(store.scanHistory).toHaveLength(1)
  })

  it.each(['done', 'failed', 'canceled', 'replaced'])(
    'leaves a scan that is %s as it is',
    async (status) => {
      saveHistory([savedScan({ jobExternalId: 'elsewhere-1', status, startedElsewhere: true })])
      const store = await pageShowingFolder1()

      jobStarts('elsewhere-1', 'Processing')
      await flushPromises()

      expect(store.scanHistory[0]?.status).toBe(status)
    },
  )

  it('does not take a late Queued event for a downgrade of a running job', async () => {
    saveHistory([
      savedScan({ jobExternalId: 'elsewhere-1', status: 'running', startedElsewhere: true }),
    ])
    const store = await pageShowingFolder1()

    jobStarts('elsewhere-1', 'Queued')
    await flushPromises()

    expect(store.scanHistory[0]?.status).toBe('running')
  })

  it('leaves this page’s own queued scan to its own follower', async () => {
    saveTask(savedScan({ jobExternalId: 'own-1', status: 'queued' }))
    serverSays(queued)
    const store = await newStore()
    store.checkScanResults()
    await flushPromises()

    jobStarts('own-1', 'Processing')
    await flushPromises()

    expect(savedTask()).toMatchObject({ jobExternalId: 'own-1', status: 'queued' })
    expect(store.scanHistory).toEqual([])
  })

  it('ignores a job of a folder the page does not have', async () => {
    const store = await pageShowingFolder1()

    jobStarts('elsewhere-1', 'Processing', { rootFolderPath: '/srv/removed' })
    await flushPromises()

    expect(store.scanHistory).toEqual([])
  })

  it('does not bring back a job the user erased', async () => {
    getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Failed' })])
    const store = await pageShowingFolder1()
    await store.checkScanResults()
    await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
    await store.deleteScans(['elsewhere-1'])
    expect(store.scanHistory).toEqual([])

    jobStarts('elsewhere-1', 'Processing')
    await flushPromises()

    expect(store.scanHistory).toEqual([])
  })

  it('writes nothing once the store was disposed', async () => {
    const store = await pageShowingFolder1()
    const [heard] = [...signalR.jobChanged]

    store.$dispose()
    heard?.({
      jobExternalId: 'elsewhere-1',
      status: 'Processing',
      rootFolderPath: '/srv/1',
      startedAt: '2026-10-21T10:01:00Z',
    })
    await flushPromises()

    expect(JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')).toEqual([])
  })

  describe('and the results area of the folder shown', () => {
    it('stages Scanning… with a toast when the folder is seen', async () => {
      const store = await pageShowingFolder1()
      serverSays(running)

      jobStarts('elsewhere-1', 'Processing')

      await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
      expect(toastMessages()).toEqual([])
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await vi.waitFor(() =>
        expect(toastMessages()).toEqual(['Another browser is scanning Folder 1']),
      )
      expect(store.resultsArea?.kind).toBe('scanning')
    })

    it('says nothing while the job waits behind another, and stages when it runs', async () => {
      const store = await pageShowingFolder1()
      serverSays(queued)

      jobStarts('elsewhere-1', 'Queued')
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('queued'))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])

      jobStarts('elsewhere-1', 'Processing')

      await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await vi.waitFor(() =>
        expect(toastMessages()).toEqual(['Another browser is scanning Folder 1']),
      )
    })

    it('applies it plainly in a tab nobody sees, and stages it once seen if it still runs', async () => {
      const store = await pageShowingFolder1()
      serverSays(running)
      hideTab()

      jobStarts('elsewhere-1', 'Processing')
      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('scanning'))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])

      showTab()

      await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await vi.waitFor(() =>
        expect(toastMessages()).toEqual(['Another browser is scanning Folder 1']),
      )
    })
  })
})
