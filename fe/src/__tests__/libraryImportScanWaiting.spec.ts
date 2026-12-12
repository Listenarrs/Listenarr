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
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'
import { START_RETRY_MS } from '@/utils/libraryImportScanTask'
import {
  completed,
  disposeStores,
  getUnmatchedScanStatus,
  httpError,
  newStore,
  queued,
  resetHarness,
  running,
  saveTask,
  savedScan,
  savedTask,
  scanEnds,
  scanUnmatchedFiles,
  serverSays,
  twoTabs,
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

const BLOCKED_BY = { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:30:00Z' }

// The job that comes ahead of the page's own once the first one ended
const NEXT_BLOCKED_BY = { rootFolderPath: '/srv/third', startedAt: '2026-10-21T10:35:00Z' }

// The server's answer to the click: the scan of the folder under another id (joined), or the page's
// own job behind another folder's (queued)
async function waitingStore(reason: 'joined' | 'queued') {
  scanUnmatchedFiles.mockResolvedValueOnce({
    jobExternalId: reason === 'joined' ? 'other-job' : 'job-1',
    outcome: reason,
    blockedBy: BLOCKED_BY,
  })
  const store = await newStore()
  await store.triggerScan(1)
  return store
}

const endedAs =
  (status: string, extra: object = {}) =>
  (jobExternalId: string) => ({
    jobExternalId,
    status,
    items: [],
    ...extra,
  })

describe('a Library Import scan that waits for another job', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  describe('the scan it joined', () => {
    // Its rows can't be built: it ends failed, and a failed scan has nobody to wait for
    it('is no longer waiting when the results of the scan it joined cannot be read', async () => {
      const store = await waitingStore('joined')
      serverSays((jobExternalId) => ({
        jobExternalId,
        status: 'Completed',
        items: [null],
      }))

      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(savedTask()?.waitingForUser).toBeUndefined()
    })

    it('forgets the id made at the click once it took the results of the scan it joined', async () => {
      const store = await waitingStore('joined')
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))

      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      expect(savedTask()?.ownJobExternalId).toBeUndefined()
    })

    it('takes its results when it ends with some, and says the page settled it', async () => {
      serverSays(running)
      const store = await waitingStore('joined')
      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'joined' })

      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      expect(store.scanTask).toMatchObject({ resolvedAutomatically: 'joined', itemCount: 1 })
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(Object.keys(store.items)).toEqual(['/srv/1/A.mp3'])
    })

    it.each([
      ['Failed', { errorReason: 'folder-changed' }],
      ['Canceled', {}],
    ])(
      'starts its own job, under the id made at the click, when it ends %s',
      async (status, extra) => {
        const store = await waitingStore('joined')
        serverSays((jobExternalId) =>
          jobExternalId === 'other-job'
            ? endedAs(status, extra)(jobExternalId)
            : running(jobExternalId),
        )

        scanEnds('other-job')

        await vi.waitFor(() => expect(scanUnmatchedFiles).toHaveBeenCalledTimes(2))
        expect(scanUnmatchedFiles).toHaveBeenLastCalledWith(1, 'job-1')
        await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
        expect(store.scanTask).toMatchObject({
          jobExternalId: 'job-1',
          resolvedAutomatically: 'started-after-joined-scan-ended',
        })
        expect(store.scanTask?.waitingForUser).toBeUndefined()
        expect(store.scanTask?.joined).toBeUndefined()
        expect(store.scanTask?.ownJobExternalId).toBeUndefined()
        // The joined scan's id is not kept
        expect([store.scanTask, ...store.scanHistory].map((task) => task!.jobExternalId)).toEqual([
          'job-1',
        ])
        expect(savedTask()).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
      },
    )

    // The server restarted while the page waited: it knows nothing of the joined scan, which is no
    // answer for the user either. The page's own scan still has to run
    it('starts its own job, as when the scan it joined failed, when the server no longer knows the joined scan', async () => {
      const store = await waitingStore('joined')
      getUnmatchedScanStatus.mockImplementation(async (jobExternalId: string) => {
        if (jobExternalId === 'other-job') throw httpError(404)
        return { jobExternalId, status: 'Processing' }
      })

      scanEnds('other-job')

      await vi.waitFor(() => expect(scanUnmatchedFiles).toHaveBeenLastCalledWith(1, 'job-1'))
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
      expect(store.scanTask).toMatchObject({
        jobExternalId: 'job-1',
        resolvedAutomatically: 'started-after-joined-scan-ended',
      })
    })

    // The store is disposed (the page gone, hot reload) just as the scan it joined ends: the start of
    // its own that follows is another tab's to pick up
    it('sends no start of its own from a store disposed while the joined scan ended', async () => {
      const store = await waitingStore('joined')
      serverSays((jobExternalId) =>
        jobExternalId === 'other-job' ? endedAs('Failed')(jobExternalId) : running(jobExternalId),
      )
      vi.stubGlobal('navigator', {
        locks: {
          request: async (_name: string, change: () => unknown) => {
            const decided = await change()
            store.$dispose()
            return decided
          },
        },
      })
      try {
        scanEnds('other-job')
        await vi.waitFor(() => expect(store.scanTask?.jobExternalId).toBe('job-1'))
        await flushPromises()

        expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('saves its own start, starting with no try counted, before it is sent', async () => {
      const store = await waitingStore('joined')
      let savedWhenSent: unknown = null
      scanUnmatchedFiles.mockImplementationOnce((_folder: number, jobExternalId: string) => {
        savedWhenSent = savedTask()
        return Promise.resolve({ jobExternalId, outcome: 'started' })
      })
      serverSays((jobExternalId) =>
        jobExternalId === 'other-job' ? endedAs('Canceled')(jobExternalId) : running(jobExternalId),
      )

      scanEnds('other-job')

      await vi.waitFor(() =>
        expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' }),
      )
      expect(savedWhenSent).toMatchObject({
        jobExternalId: 'job-1',
        status: 'starting',
        startTries: 0,
      })
    })

    it('goes through the steps of a click for its own start: refused, it fails', async () => {
      const store = await waitingStore('joined')
      scanUnmatchedFiles.mockRejectedValueOnce(httpError(500, { message: 'Not now' }))
      serverSays((jobExternalId) =>
        jobExternalId === 'other-job' ? endedAs('Canceled')(jobExternalId) : running(jobExternalId),
      )

      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
      expect(store.scanTask).toMatchObject({
        jobExternalId: 'job-1',
        error: 'Not now',
        resolvedAutomatically: 'started-after-joined-scan-ended',
      })
    })

    it('stays waiting while the scan it joined only moves from queued to running', async () => {
      serverSays(queued)
      const store = await waitingStore('joined')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      serverSays(running)
      scanEnds('other-job')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'joined' })
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })

    // Nothing to start under: the page did not keep its own id
    it('just fails when it ends without results and the page has no id of its own to start under', async () => {
      saveTask(
        savedScan({
          jobExternalId: 'other-job',
          joined: true,
          waitingForUser: { reason: 'joined', blockedBy: BLOCKED_BY },
        }),
      )
      serverSays(endedAs('Failed'))
      const store = await newStore()

      store.checkScanResults()

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
      expect(scanUnmatchedFiles).not.toHaveBeenCalled()
      expect(store.scanTask?.waitingForUser).toBeUndefined()
    })

    it.each([
      ['Replaced', 'replaced'],
      ['Expired', 'expired'],
    ])('is %s without any decision of the page', async (serverStatus, status) => {
      const store = await waitingStore('joined')
      serverSays(endedAs(serverStatus))

      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe(status))
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    })
  })

  describe('the job ahead of it in the queue', () => {
    it.each([
      ['starts running', running],
      ['finishes before it is seen running', (id: string) => completed(id, '/srv/1/A.mp3')],
    ])('says the page settled it when its turn came and it %s', async (_, answer) => {
      serverSays(queued)
      const store = await waitingStore('queued')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))
      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })

      serverSays(answer)
      scanEnds('job-1')

      await vi.waitFor(() => expect(store.scanTask?.waitingForUser).toBeUndefined())
      expect(store.scanTask?.resolvedAutomatically).toBe('started-after-wait')
    })

    it('stops waiting without a word when it ends without ever running', async () => {
      serverSays(queued)
      const store = await waitingStore('queued')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      serverSays(endedAs('Canceled'))
      scanEnds('job-1')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('canceled'))
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })

    it('names the job ahead of it as the server says now, saved for every tab, while it stays queued', async () => {
      serverSays(queued)
      const store = await waitingStore('queued')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      serverSays((jobExternalId) => ({ ...queued(jobExternalId), blockedBy: NEXT_BLOCKED_BY }))
      scanEnds('job-1')

      await vi.waitFor(() =>
        expect(store.scanTask?.waitingForUser?.blockedBy).toEqual(NEXT_BLOCKED_BY),
      )
      expect(savedTask().waitingForUser).toEqual({ reason: 'queued', blockedBy: NEXT_BLOCKED_BY })
    })

    // The scan it joined is the one the modal names, whatever job it waits behind in turn
    it('keeps naming the scan it joined while that scan is queued behind another job', async () => {
      serverSays((jobExternalId) => ({ ...queued(jobExternalId), blockedBy: NEXT_BLOCKED_BY }))
      const store = await waitingStore('joined')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      scanEnds('other-job')
      await Promise.resolve()

      expect(store.scanTask?.waitingForUser?.blockedBy).toEqual(BLOCKED_BY)
    })

    it('stays waiting while it is queued', async () => {
      serverSays(queued)
      const store = await waitingStore('queued')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      scanEnds('job-1')
      await Promise.resolve()

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })
    })
  })

  // The toast "needs your attention" is for the tab whose start was answered, once: another tab,
  // or this one after a reload, only shows the scan
  describe('the tab that got the answer', () => {
    it.each(['joined', 'queued'] as const)(
      'is the only one that knows the scan was put in waiting (%s)',
      async (reason) => {
        serverSays(queued)
        scanUnmatchedFiles.mockResolvedValueOnce({
          jobExternalId: reason === 'joined' ? 'other-job' : 'job-1',
          outcome: reason,
          blockedBy: BLOCKED_BY,
        })
        const { firstTab, secondTab } = await twoTabs()

        await firstTab.triggerScan(1)
        secondTab.checkScanResults()

        expect(firstTab.waitingAnsweredFor).toBe(firstTab.scanTask?.jobExternalId)
        expect(secondTab.scanTask?.waitingForUser).toMatchObject({ reason })
        expect(secondTab.waitingAnsweredFor).toBeNull()
      },
    )

    it('is no tab after a reload', async () => {
      serverSays(queued)
      const closedTab = await waitingStore('joined')
      closedTab.$dispose()
      setActivePinia(createPinia())

      const reloaded = await newStore()
      reloaded.checkScanResults()

      expect(reloaded.scanTask?.waitingForUser).toBeDefined()
      expect(reloaded.waitingAnsweredFor).toBeNull()
    })

    it('knows a scan its start did not answer at once, found waiting by the follow-up question', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
      scanUnmatchedFiles.mockRejectedValueOnce(httpError(503))
      getUnmatchedScanStatus.mockResolvedValue({
        jobExternalId: 'job-1',
        status: 'Queued',
        blockedBy: BLOCKED_BY,
      })
      const store = await newStore()
      await store.triggerScan(1)

      await vi.advanceTimersByTimeAsync(START_RETRY_MS)

      await vi.waitFor(() =>
        expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' }),
      )
      expect(store.waitingAnsweredFor).toBe('job-1')
    })
  })

  // Follow it, or Wait: the user decided, so the page settles nothing for them afterwards
  describe('once the user decided', () => {
    it('forgets that the scan waits, saved for every tab', async () => {
      const store = await waitingStore('joined')

      await store.stopWaitingForUser('other-job')

      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(savedTask()?.waitingForUser).toBeUndefined()
      expect(store.scanTask).toMatchObject({ jobExternalId: 'other-job', joined: true })
    })

    it('leaves another scan alone', async () => {
      const store = await waitingStore('joined')

      await store.stopWaitingForUser('an-earlier-scan')

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'joined' })
    })

    // Its own start will never go out: the id made at the click is not kept
    it('forgets the id made at the click once the user decided to follow the scan', async () => {
      const store = await waitingStore('joined')

      await store.stopWaitingForUser('other-job')

      expect(store.scanTask?.ownJobExternalId).toBeUndefined()
      expect(savedTask()?.ownJobExternalId).toBeUndefined()
    })

    it('settles nothing when the scan it joined ends with results', async () => {
      const store = await waitingStore('joined')
      await store.stopWaitingForUser('other-job')

      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })

    it('turns invalid, and starts nothing, when the server no longer knows the scan it followed', async () => {
      const store = await waitingStore('joined')
      await store.stopWaitingForUser('other-job')
      getUnmatchedScanStatus.mockRejectedValue(httpError(404))

      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('invalid'))
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    })

    it('starts nothing of its own when the scan it joined fails', async () => {
      const store = await waitingStore('joined')
      await store.stopWaitingForUser('other-job')

      serverSays(endedAs('Failed'))
      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    })

    it('settles nothing when the job ahead of a queued scan starts it', async () => {
      serverSays(queued)
      const store = await waitingStore('queued')
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))
      await store.stopWaitingForUser('job-1')

      serverSays(running)
      scanEnds('job-1')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })
  })
})
