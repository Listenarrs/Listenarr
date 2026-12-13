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
import { createPinia, getActivePinia } from 'pinia'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  cancelUnmatchedScan,
  completed,
  deferred,
  disposeStores,
  getRootFolders,
  getUnmatchedJobs,
  getUnmatchedScanStatus,
  HISTORY_KEY,
  jobStarts,
  newStore,
  queued,
  reconnect,
  resetHarness,
  running,
  savedScan,
  saveHistory,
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

// A job another browser started, as the server lists it (GET unmatched-jobs)
function listedJob(extra: Record<string, unknown> = {}) {
  return {
    jobExternalId: 'elsewhere-1',
    rootFolderPath: '/srv/1',
    status: 'Completed',
    enqueuedAt: '2026-10-21T10:00:00Z',
    completedAt: '2026-10-21T10:05:00Z',
    expiresAt: '2099-01-01T00:00:00Z',
    itemCount: 3,
    ...extra,
  }
}

async function storeWithFolders() {
  const store = await newStore()
  useRootFoldersStore().folders = [
    { id: 1, name: 'Folder 1', path: '/srv/1' },
    { id: 2, name: 'Folder 2', path: '/srv/2' },
  ] as never
  return store
}

// The page opens while the server holds these jobs
async function openPage(jobs: object[]) {
  getUnmatchedJobs.mockResolvedValue(jobs)
  const store = await storeWithFolders()
  await store.checkScanResults()
  return store
}

describe('the scans the server holds for other browsers', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  describe('listed in the history', () => {
    it('lists the finished job a fresh browser finds, with its folder and its results count', async () => {
      const store = await openPage([listedJob()])

      await vi.waitFor(() =>
        expect(store.scanHistory).toMatchObject([
          {
            jobExternalId: 'elsewhere-1',
            rootFolderId: 1,
            folderName: 'Folder 1',
            status: 'done',
            startedElsewhere: true,
            itemCount: 3,
            startedAt: '2026-10-21T10:00:00Z',
            finishedAt: '2026-10-21T10:05:00Z',
          },
        ]),
      )
      // Another browser's scan is never this browser's current one
      expect(store.scanTask).toBeNull()
    })

    it.each([
      ['Queued', {}, { status: 'queued' }],
      ['Processing', {}, { status: 'running' }],
      [
        'Failed',
        { errorReason: 'folder-inaccessible' },
        { status: 'failed', errorReason: 'folder-inaccessible' },
      ],
      ['Canceled', {}, { status: 'canceled', errorReason: 'canceled-elsewhere' }],
    ])('shows a %s job as the server says it', async (status, extra, expected) => {
      // The status a followed job answers is the one the list gave
      serverSays(status === 'Queued' ? queued : running)
      const store = await openPage([listedJob({ status, ...extra })])

      await vi.waitFor(() => expect(store.scanHistory[0]).toMatchObject(expected))
    })

    // The cog counts what happens while the user works, not what was there when the page opened
    it('notes what the page found when it opened, and whether it was active then', async () => {
      const store = await openPage([
        listedJob(),
        listedJob({ jobExternalId: 'elsewhere-2', status: 'Processing' }),
      ])
      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(2))

      expect(store.scanHistory.map((scan) => [scan.jobExternalId, scan.foundAtOpenActive])).toEqual(
        expect.arrayContaining([
          ['elsewhere-1', false],
          ['elsewhere-2', true],
        ]),
      )
    })

    it('notes nothing for a job a later check of the page finds, which is news', async () => {
      const store = await openPage([])
      await vi.waitFor(() => expect(getUnmatchedJobs).toHaveBeenCalledTimes(1))
      getUnmatchedJobs.mockResolvedValue([listedJob()])

      await store.checkScanResults()

      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
      expect(store.scanHistory[0]).not.toHaveProperty('foundAtOpenActive')
    })

    it('keeps the order of the server: newest first, among the scans of this browser', async () => {
      saveHistory([
        savedScan({ jobExternalId: 'own-new', status: 'done', startedAt: '2026-10-21T11:00:00Z' }),
        savedScan({ jobExternalId: 'own-old', status: 'done', startedAt: '2026-10-21T09:00:00Z' }),
      ])

      const store = await openPage([listedJob()])

      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(3))
      expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual([
        'own-new',
        'elsewhere-1',
        'own-old',
      ])
    })

    it('ignores a job of a folder the page does not have', async () => {
      const store = await openPage([listedJob({ rootFolderPath: '/srv/removed' })])
      await vi.waitFor(() => expect(getUnmatchedJobs).toHaveBeenCalled())
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(store.scanHistory).toEqual([])
    })

    it('does not list again a job this browser already has', async () => {
      saveHistory([savedScan({ jobExternalId: 'elsewhere-1', status: 'done', itemCount: 3 })])

      const store = await openPage([listedJob()])
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(store.scanHistory).toHaveLength(1)
      expect(store.scanHistory[0]?.startedElsewhere).toBeUndefined()
    })

    it('lists a job once when two tabs read it', async () => {
      getUnmatchedJobs.mockResolvedValue([listedJob()])
      const { useLibraryImportStore } = await import('@/stores/libraryImport')
      const tabs = [createPinia(), createPinia()].map((pinia) => {
        useRootFoldersStore(pinia).folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
        return useLibraryImportStore(pinia)
      })

      await Promise.all(tabs.map((tab) => tab.checkScanResults()))
      await vi.waitFor(() => expect(getUnmatchedJobs).toHaveBeenCalledTimes(2))
      await new Promise((resolve) => setTimeout(resolve, 0))

      const saved = JSON.parse(localStorage.getItem(HISTORY_KEY)!)
      expect(saved.map((scan: { jobExternalId: string }) => scan.jobExternalId)).toEqual([
        'elsewhere-1',
      ])
    })

    // The tab that listed it may close: the other tabs follow the job to its end
    it('is followed by another tab that read it from the shared storage', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      const { useLibraryImportStore } = await import('@/stores/libraryImport')
      const [listingTab, followingTab] = [createPinia(), createPinia()].map((pinia) => {
        useRootFoldersStore(pinia).folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
        const tab = useLibraryImportStore(pinia)
        tab.checkScanResults()
        return tab
      })
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing' })])
      await listingTab!.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      listingTab!.$dispose()
      window.dispatchEvent(new StorageEvent('storage', { key: HISTORY_KEY }))
      await vi.advanceTimersByTimeAsync(0)
      expect(followingTab!.scanHistory[0]?.status).toBe('running')

      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      await vi.advanceTimersByTimeAsync(5_000)

      expect(followingTab!.scanHistory[0]?.status).toBe('done')
    })

    it('does not bring back a scan the user cleared', async () => {
      // Older than a newer scan of its folder: stale, so it can be cleared
      saveHistory([
        savedScan({ jobExternalId: 'newer', status: 'done', startedAt: '2026-10-21T12:00:00Z' }),
      ])
      const store = await openPage([listedJob({ status: 'Failed', errorReason: 'scan-failed' })])
      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(2))
      await store.deleteScans(['elsewhere-1'])
      expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual(['newer'])

      scanEnds('anything')
      await vi.waitFor(() => expect(getUnmatchedJobs).toHaveBeenCalledTimes(2))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual(['newer'])
    })
  })

  describe('asked for at the moments done jobs are asked about', () => {
    it.each([
      ['a scan ends', () => scanEnds('any-job')],
      ['SignalR reconnects', () => reconnect()],
      ['the tab is shown again', () => document.dispatchEvent(new Event('visibilitychange'))],
    ])('lists the server jobs again when %s', async (_, moment) => {
      const store = await openPage([])
      await vi.waitFor(() => expect(getUnmatchedJobs).toHaveBeenCalledTimes(1))
      getUnmatchedJobs.mockResolvedValue([listedJob()])

      moment()

      await vi.waitFor(() => expect(store.scanHistory[0]?.jobExternalId).toBe('elsewhere-1'))
    })

    // A store disposed (the page gone) while the list is on its way, or while the merge waits for
    // the lock: nothing is written, and no job is followed that nothing would stop
    it.each([
      ['on its way', false],
      ['waiting for the lock', true],
    ])(
      'writes and follows nothing when the store is disposed with the list %s',
      async (_, held) => {
        const list = deferred<object[]>()
        getUnmatchedJobs.mockReturnValue(list.promise)
        const store = await storeWithFolders()
        await store.checkScanResults()
        let release!: () => void
        if (held) void withScanStateLock(() => new Promise<void>((resolve) => (release = resolve)))
        if (held) list.resolve([listedJob({ status: 'Processing' })])
        if (held) await new Promise((resolve) => setTimeout(resolve, 0))

        store.$dispose()
        if (held) release()
        else list.resolve([listedJob({ status: 'Processing' })])
        await new Promise((resolve) => setTimeout(resolve, 0))

        expect(JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]')).toEqual([])
        expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      },
    )

    it('does not wait for the list to restore the scans', async () => {
      getUnmatchedJobs.mockReturnValue(new Promise(() => undefined))
      const store = await storeWithFolders()

      await expect(store.checkScanResults()).resolves.toBeUndefined()
    })
  })

  describe('a running job of another browser', () => {
    it('is followed to its end, and its results go to the folder shown', async () => {
      serverSays(running)
      const store = await storeWithFolders()
      getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing' })])
      await store.initFromRootFolder(1)
      await store.checkScanResults()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))

      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      scanEnds('elsewhere-1')

      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      expect(store.scanHistory[0]).toMatchObject({ itemCount: 1, startedElsewhere: true })
      expect(store.itemList.map((item) => item.fullPath)).toEqual(['/srv/1/A.mp3'])
    })

    it('leaves the rows of the folder shown alone when it ended on another folder', async () => {
      serverSays(running)
      const store = await storeWithFolders()
      getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing' })])
      await store.initFromRootFolder(2)
      await store.checkScanResults()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))

      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      scanEnds('elsewhere-1')

      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      expect(store.itemList).toEqual([])
    })

    it('shows how it ended when it failed or was canceled', async () => {
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))

      serverSays((jobExternalId) => ({ jobExternalId, status: 'Canceled', items: [] }))
      scanEnds('elsewhere-1')

      await vi.waitFor(() =>
        expect(store.scanHistory[0]).toMatchObject({
          status: 'canceled',
          errorReason: 'canceled-elsewhere',
        }),
      )
    })

    it('is asked about every 5 seconds until it ends, and no more once it did', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      serverSays(running)
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedScanStatus.mockClear()

      await vi.advanceTimersByTimeAsync(10_000)
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(2)

      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      await vi.advanceTimersByTimeAsync(5_000)
      expect(store.scanHistory[0]?.status).toBe('done')
      getUnmatchedScanStatus.mockClear()
      await vi.advanceTimersByTimeAsync(20_000)

      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('stops being asked about when the store is disposed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.advanceTimersByTimeAsync(0)
      store.$dispose()
      getUnmatchedScanStatus.mockClear()

      await vi.advanceTimersByTimeAsync(20_000)

      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('does not block this browser from scanning', async () => {
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))

      expect(store.scanTaskActive).toBe(false)
      await expect(store.triggerScan(2)).resolves.toBe(true)
    })

    it('becomes the joined scan when this browser scans its folder', async () => {
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      const { scanUnmatchedFiles } = await import('./support/libraryImportScanHarness')
      scanUnmatchedFiles.mockResolvedValue({
        jobExternalId: 'elsewhere-1',
        outcome: 'joined',
        blockedBy: { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:00:00Z' },
      })

      await store.triggerScan(1)

      await vi.waitFor(() => expect(store.scanTask?.jobExternalId).toBe('elsewhere-1'))
      expect(store.scanHistory.map((scan) => scan.jobExternalId)).not.toContain('elsewhere-1')
    })

    it('has its folder show as scanning, while it runs', async () => {
      const store = await storeWithFolders()
      getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing' })])
      await store.initFromRootFolder(1)
      await store.checkScanResults()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      expect(store.scanStatus).toBe('scanning')
      expect(store.elsewhereScanning).toBe(true)

      await store.initFromRootFolder(2)

      expect(store.scanStatus).not.toBe('scanning')
    })

    it('is canceled here when the user confirms, and says so', async () => {
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      cancelUnmatchedScan.mockResolvedValue({ status: 'Canceled' })

      await store.cancelScan('elsewhere-1')

      expect(cancelUnmatchedScan).toHaveBeenCalledWith('elsewhere-1')
      await vi.waitFor(() =>
        expect(store.scanHistory[0]).toMatchObject({
          status: 'canceled',
          errorReason: 'canceled-here',
        }),
      )
    })

    // It ended just before the cancel reached the server: the cancel answers what it is
    it('is not asked about any more once it is canceling', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.advanceTimersByTimeAsync(0)
      cancelUnmatchedScan.mockReturnValue(new Promise(() => undefined))
      void store.cancelScan('elsewhere-1')
      await vi.advanceTimersByTimeAsync(0)
      getUnmatchedScanStatus.mockClear()

      await vi.advanceTimersByTimeAsync(10_000)

      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('shows the results of a job that completed before its cancel arrived', async () => {
      const store = await storeWithFolders()
      getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing' })])
      await store.initFromRootFolder(1)
      await store.checkScanResults()
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      cancelUnmatchedScan.mockResolvedValue({ status: 'Completed' })
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))

      await store.cancelScan('elsewhere-1')

      await vi.waitFor(() =>
        expect(store.scanHistory[0]).toMatchObject({ status: 'done', itemCount: 1 }),
      )
      expect(store.itemList.map((item) => item.fullPath)).toEqual(['/srv/1/A.mp3'])
    })

    it('is canceling, saved, until the server answers the cancel', async () => {
      const store = await openPage([listedJob({ status: 'Processing' })])
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
      cancelUnmatchedScan.mockReturnValue(new Promise(() => undefined))

      void store.cancelScan('elsewhere-1')

      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('canceling'))
      expect(JSON.parse(localStorage.getItem(HISTORY_KEY)!)[0].status).toBe('canceling')
      expect(store.scanTaskActive).toBe(false)
    })
  })

  describe('turns stale like any scan', () => {
    // A newer scan of its folder started: the server answers Replaced when asked, at a scan's end
    it('turns replaced when the server says so', async () => {
      const store = await openPage([listedJob()])
      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('done'))
      getUnmatchedScanStatus.mockResolvedValue({ jobExternalId: 'elsewhere-1', status: 'Replaced' })

      scanEnds('another-job')

      await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('replaced'))
    })
  })

  // The Jobs page and the cog are open without Library Import ever loaded the root folders
  describe('before the root folders are loaded', () => {
    const FOLDERS = [{ id: 1, name: 'Folder 1', path: '/srv/1' }]

    it('loads them to list the job a fresh page finds, as found when it opened', async () => {
      getRootFolders.mockResolvedValue(FOLDERS)
      getUnmatchedJobs.mockResolvedValue([listedJob()])
      const store = await newStore()

      await store.checkScanResults()

      await vi.waitFor(() =>
        expect(store.scanHistory).toMatchObject([
          {
            jobExternalId: 'elsewhere-1',
            rootFolderId: 1,
            folderName: 'Folder 1',
            foundAtOpenActive: false,
          },
        ]),
      )
    })

    it('loads them once for the events that come at the same time', async () => {
      getRootFolders.mockResolvedValue(FOLDERS)
      const store = await newStore()
      await store.checkScanResults()

      jobStarts('theirs-1', 'Queued')
      jobStarts('theirs-1', 'Processing')

      await vi.waitFor(() =>
        expect(store.scanHistory).toMatchObject([{ jobExternalId: 'theirs-1', status: 'running' }]),
      )
      expect(getRootFolders).toHaveBeenCalledTimes(1)
    })
  })
})
