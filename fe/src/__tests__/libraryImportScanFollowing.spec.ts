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
import { flushPromises } from '@vue/test-utils'
import {
  canceledEvent,
  completedEvent,
  deferred,
  disposeStores,
  failedEvent,
  getUnmatchedResults,
  newStore,
  queuedEvent,
  resetHarness,
  resultsOf,
  runningEvent,
  sentCommands,
  server,
  serverPushes,
  startAnswer,
} from './support/libraryImportScanHarness'

vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

const startedStore = async () => {
  const store = await newStore()
  await store.triggerScan(1)
  return store
}

describe('a followed Library Import scan shows what the server tells', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  it('is queued while the server says it waits behind another job, and running when its turn came', async () => {
    const store = await newStore()
    server.commandAnswers.set('start', () =>
      startAnswer('job-1', {
        outcome: 'queued',
        blockedBy: { rootFolderPath: '/srv/2', startedAt: '2026-10-21T09:00:00Z' },
      }),
    )
    await store.triggerScan(1)
    expect(store.scanTask?.status).toBe('queued')

    serverPushes(runningEvent('job-1'))

    expect(store.scanTask?.status).toBe('running')
  })

  it('takes the results of a completed scan once, and shows it done once they are in the rows', async () => {
    const store = await startedStore()
    const results = deferred<unknown>()
    getUnmatchedResults.mockReturnValue(results.promise)

    serverPushes(completedEvent('job-1', 2))
    await flushPromises()

    // Running for the page until its rows are there: never done without them
    expect(store.scanTask?.status).toBe('running')
    expect(store.itemList).toHaveLength(0)

    results.resolve(resultsOf('/srv/1/A.mp3', '/srv/1/B.mp3'))
    await flushPromises()

    expect(store.scanTask).toMatchObject({ status: 'done', itemCount: 2 })
    expect(store.itemList.map((item) => item.fullPath)).toEqual(['/srv/1/A.mp3', '/srv/1/B.mp3'])
    expect(server.queries.filter((query) => query.query === 'results')).toHaveLength(1)
  })

  it('asks for no results while another folder is shown: the server keeps them for when it is', async () => {
    const store = await startedStore()
    await store.initFromRootFolder(2)

    serverPushes(completedEvent('job-1', 2))
    await flushPromises()

    expect(server.queries.filter((query) => query.query === 'results')).toEqual([])
    expect(store.scanTask).toMatchObject({ status: 'done', itemCount: 2 })
  })

  it('ends failed, with the server’s reason, when the server says it failed', async () => {
    const store = await startedStore()

    serverPushes(failedEvent('job-1', { error: 'Disk gone', errorReason: 'folder-inaccessible' }))

    expect(store.scanTask).toMatchObject({
      status: 'failed',
      error: 'Disk gone',
      errorReason: 'folder-inaccessible',
    })
    expect(store.scanTaskActive).toBe(false)
  })

  it('ends canceled when the server says it was canceled', async () => {
    const store = await startedStore()

    serverPushes(canceledEvent('job-1'))

    expect(store.scanTask?.status).toBe('canceled')
  })

  it('ends failed, saying so, when the results of a completed scan cannot be read', async () => {
    const store = await startedStore()
    getUnmatchedResults.mockRejectedValue(new Error('unreadable'))

    serverPushes(completedEvent('job-1', 2))
    await flushPromises()

    expect(store.scanTask).toMatchObject({
      status: 'failed',
      error: 'The server sent an answer about this scan the page could not read.',
    })
  })

  it('never asks the server about a scan by itself: its events say how it goes', async () => {
    await startedStore()

    await vi.advanceTimersByTimeAsync(10 * 60_000)

    expect(server.queries.map((query) => query.query)).not.toContain('status')
    expect(server.queries.filter((query) => query.query === 'list')).toHaveLength(0)
  })

  it('finds a scan the server says runs after a reload, from its list', async () => {
    const store = await newStore()
    server.queryAnswers.set('list', () => ({
      jobs: [
        {
          jobExternalId: 'job-7',
          rootFolderPath: '/srv/1',
          status: 'Processing',
          enqueuedAt: '2026-10-21T10:00:00Z',
          eventId: '1765700000000-3',
          origin: { browserId: 'browser-own', sessionId: 'tab-own' },
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: null,
        },
      ],
      latestEventId: '1765700000000-3',
      bootTimestamp: 1765700000000,
      eventReplayLimit: 300,
    }))

    await server.handler!.resync(() => true)

    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-7', status: 'running' })
    expect(store.scanTaskActive).toBe(true)
  })

  it('shows a scan an earlier event of this page made, queued then running, as one scan', async () => {
    const store = await newStore()

    serverPushes(queuedEvent('job-1'), runningEvent('job-1'))

    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
    expect(store.scanHistory).toHaveLength(0)
    expect(sentCommands('start')).toHaveLength(0)
  })
})
