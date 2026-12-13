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

// The server's answer to the click: the page's own job behind another folder's (queued)
async function waitingStore() {
  scanUnmatchedFiles.mockResolvedValueOnce({
    jobExternalId: 'job-1',
    outcome: 'queued',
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

  describe('the job ahead of it in the queue', () => {
    it.each([
      ['starts running', running],
      ['finishes before it is seen running', (id: string) => completed(id, '/srv/1/A.mp3')],
    ])('says the page settled it when its turn came and it %s', async (_, answer) => {
      serverSays(queued)
      const store = await waitingStore()
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))
      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })

      serverSays(answer)
      scanEnds('job-1')

      await vi.waitFor(() => expect(store.scanTask?.waitingForUser).toBeUndefined())
      expect(store.scanTask?.resolvedAutomatically).toBe('started-after-wait')
    })

    it('keeps what it waited behind once its turn came', async () => {
      serverSays(queued)
      const store = await waitingStore()
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      serverSays(running)
      scanEnds('job-1')

      await vi.waitFor(() => expect(store.scanTask?.waitingForUser).toBeUndefined())
      expect(store.scanTask?.waitedBehind).toBe(BLOCKED_BY.rootFolderPath)
    })

    it('stops waiting without a word when it ends without ever running', async () => {
      serverSays(queued)
      const store = await waitingStore()
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      serverSays(endedAs('Canceled'))
      scanEnds('job-1')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('canceled'))
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })

    it('names the job ahead of it as the server says now, saved for every tab, while it stays queued', async () => {
      serverSays(queued)
      const store = await waitingStore()
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      serverSays((jobExternalId) => ({ ...queued(jobExternalId), blockedBy: NEXT_BLOCKED_BY }))
      scanEnds('job-1')

      await vi.waitFor(() =>
        expect(store.scanTask?.waitingForUser?.blockedBy).toEqual(NEXT_BLOCKED_BY),
      )
      expect(savedTask().waitingForUser).toEqual({ reason: 'queued', blockedBy: NEXT_BLOCKED_BY })
    })

    it('stays waiting while it is queued', async () => {
      serverSays(queued)
      const store = await waitingStore()
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

      scanEnds('job-1')
      await Promise.resolve()

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })
    })
  })

  // The toast "needs your attention" is for the tab whose start was answered, once: another tab,
  // or this one after a reload, only shows the scan
  describe('the tab that got the answer', () => {
    it('is the only one that knows the scan was put in waiting', async () => {
      serverSays(queued)
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'job-1',
        outcome: 'queued',
        blockedBy: BLOCKED_BY,
      })
      const { firstTab, secondTab } = await twoTabs()

      await firstTab.triggerScan(1)
      secondTab.checkScanResults()

      expect(firstTab.waitingAnsweredFor).toBe(firstTab.scanTask?.jobExternalId)
      expect(secondTab.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })
      expect(secondTab.waitingAnsweredFor).toBeNull()
    })

    it('is no tab after a reload', async () => {
      serverSays(queued)
      const closedTab = await waitingStore()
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

  // Queue my scan: the user decided, so the page settles nothing for them afterwards
  describe('once the user decided', () => {
    it('forgets that the scan waits, saved for every tab', async () => {
      serverSays(queued)
      const store = await waitingStore()

      await store.stopWaitingForUser('job-1')

      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(savedTask()?.waitingForUser).toBeUndefined()
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1' })
    })

    it('keeps what it waits behind, for the Jobs page to say what it waited for', async () => {
      serverSays(queued)
      const store = await waitingStore()

      await store.stopWaitingForUser('job-1')

      expect(store.scanTask?.waitedBehind).toBe(BLOCKED_BY.rootFolderPath)
      expect(savedTask()?.waitedBehind).toBe(BLOCKED_BY.rootFolderPath)
    })

    it('leaves another scan alone', async () => {
      serverSays(queued)
      const store = await waitingStore()

      await store.stopWaitingForUser('an-earlier-scan')

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })
    })

    it('settles nothing when the job ahead of a queued scan starts it', async () => {
      serverSays(queued)
      const store = await waitingStore()
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))
      await store.stopWaitingForUser('job-1')

      serverSays(running)
      scanEnds('job-1')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })
  })
})
