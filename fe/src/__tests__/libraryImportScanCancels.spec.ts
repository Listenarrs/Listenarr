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
  cancelUnmatchedScan,
  completedEvent,
  deferred,
  disposeStores,
  getUnmatchedResults,
  newStore,
  otherBrowser,
  own,
  ownOtherTab,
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

describe('canceling a Library Import scan', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  it('is canceling until the server answers, then what the server says', async () => {
    const store = await startedStore()
    const answer = deferred<{ status: string }>()
    cancelUnmatchedScan.mockReturnValue(answer.promise)

    const canceling = store.cancelScan('job-1')
    await flushPromises()

    expect(store.scanTask?.status).toBe('canceling')
    expect(sentCommands('cancel')).toEqual([{ jobExternalId: 'job-1' }])

    answer.resolve({ status: 'Canceled' })
    await canceling

    expect(store.scanTask?.status).toBe('canceled')
    expect(store.scanTaskActive).toBe(false)
  })

  it('blocks Scan while the cancel is not answered, whichever folder', async () => {
    const store = await startedStore()
    cancelUnmatchedScan.mockReturnValue(deferred().promise)
    void store.cancelScan('job-1')
    await flushPromises()

    const started = await store.triggerScan(2)

    expect(started).toBe(false)
    expect(sentCommands('start')).toHaveLength(1)
  })

  it('starts a scan of another folder once the cancel is answered', async () => {
    const store = await startedStore()
    await store.cancelScan('job-1')

    const started = await store.triggerScan(2)

    expect(started).toBe(true)
    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', rootFolderId: 2 })
  })

  it('says it was canceled instead of the previous results, and ignores a late end of the scan', async () => {
    const store = await startedStore()
    await store.cancelScan('job-1')

    serverPushes(runningEvent('job-1', {}, { eventId: '1765700000000-0' }))

    expect(store.scanTask?.status).toBe('canceled')
  })

  it('sends nothing more when asked to cancel a scan that is already canceling', async () => {
    const store = await startedStore()
    cancelUnmatchedScan.mockReturnValue(deferred().promise)
    void store.cancelScan('job-1')
    await flushPromises()

    await store.cancelScan('job-1')

    expect(sentCommands('cancel')).toHaveLength(1)
  })

  it('leaves a scan that already ended as it ended, and cancels nothing it does not know', async () => {
    const store = await startedStore()
    serverPushes(completedEvent('job-1', 0))
    await flushPromises()

    await store.cancelScan('job-1')
    await store.cancelScan('another-scan')

    expect(sentCommands('cancel')).toEqual([])
    expect(store.scanTask?.status).toBe('done')
  })

  it('shows the results of a scan the server had finished before the cancel reached it', async () => {
    const store = await startedStore()
    cancelUnmatchedScan.mockResolvedValue({ status: 'Completed' })
    getUnmatchedResults.mockResolvedValue(resultsOf('/srv/1/A.mp3'))

    await store.cancelScan('job-1')
    await flushPromises()

    expect(store.scanTask?.status).toBe('done')
    expect(store.itemList.map((item) => item.fullPath)).toEqual(['/srv/1/A.mp3'])
  })

  it('stops saying it is canceling, and tells nothing, when the cancel cannot be sent', async () => {
    const store = await startedStore()
    cancelUnmatchedScan.mockRejectedValue(new Error('Network error'))

    await store.cancelScan('job-1')

    expect(store.scanTask?.status).toBe('running')
    expect(store.scanTaskActive).toBe(true)
  })

  it('cancels a scan the page joined under the joined scan’s id', async () => {
    const store = await newStore()
    serverPushes(
      runningEvent(
        'theirs',
        { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:00:00Z' },
        { origin: otherBrowser },
      ),
    )
    server.commandAnswers.set('start', () =>
      startAnswer('theirs', {
        outcome: 'joined',
        origin: otherBrowser,
        joinedBy: [{ browserId: 'browser-own', sessionId: 'tab-own' }],
      }),
    )
    await store.triggerScan(1)

    await store.cancelScan(store.scanTask!.jobExternalId)

    expect(sentCommands('cancel')).toEqual([{ jobExternalId: 'theirs' }])
  })

  it('is canceled here when the server tells another tab of this browser canceled it', async () => {
    const store = await startedStore()

    serverPushes(canceledEvent('job-1', { triggeredBy: ownOtherTab, lastChangeBy: ownOtherTab }))

    expect(store.scanTask?.status).toBe('canceled')
    expect(store.scanTaskActive).toBe(false)
  })

  it.each([
    ['this tab', { triggeredBy: own, lastChangeBy: own }, 'canceled-here'],
    [
      'another tab of this browser',
      { triggeredBy: ownOtherTab, lastChangeBy: ownOtherTab },
      'canceled-other-tab',
    ],
    [
      'another browser',
      { triggeredBy: otherBrowser, lastChangeBy: otherBrowser },
      'canceled-elsewhere',
    ],
    ['the server', { triggeredBy: null, lastChangeBy: null }, 'canceled-here'],
  ])('says who canceled the scan: %s', async (_who, actors, errorReason) => {
    const store = await startedStore()

    serverPushes(canceledEvent('job-1', actors))

    expect(store.scanTask).toMatchObject({ status: 'canceled', errorReason })
  })

  it('keeps the scan another tab canceled while this tab started it, the server being the one who says', async () => {
    const store = await startedStore()
    serverPushes(canceledEvent('job-1', { triggeredBy: ownOtherTab }))

    expect(await store.triggerScan(1)).toBe(true)
  })

  it('does not reload the folder when a cancel answers after another scan took its place', async () => {
    const store = await startedStore()
    const answer = deferred<{ status: string }>()
    cancelUnmatchedScan.mockReturnValue(answer.promise)
    const canceling = store.cancelScan('job-1')
    await flushPromises()
    serverPushes(canceledEvent('job-1'))
    await store.triggerScan(2)
    server.queries.length = 0

    answer.resolve({ status: 'Canceled' })
    await canceling
    await flushPromises()

    expect(server.queries.filter((query) => query.query === 'folderResults')).toEqual([])
    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'running' })
  })
})
