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
import { sessionScansNewestFirst } from '@/utils/libraryImportScanTask'
import {
  completedEvent,
  disposeStores,
  newStore,
  own,
  ownOtherTab,
  queuedEvent,
  reconnect,
  refusal,
  resetHarness,
  runningEvent,
  saveHistory,
  savedScan,
  saveTask,
  server,
  serverPushes,
  startAnswer,
} from './support/libraryImportScanHarness'

vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

describe('the history, in the order the scans started', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  it('puts the scan this browser replaces by a new one after the newer scan of another browser', async () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
    saveTask(savedScan({ jobExternalId: 'own-old', status: 'done', startedAt: hoursAgo(2) }))
    saveHistory([
      savedScan({
        jobExternalId: 'foreign',
        status: 'done',
        startedAt: hoursAgo(1),
        startedElsewhere: true,
      }),
    ])
    const store = await newStore()
    await reconnect()

    await store.triggerScan(1)

    expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual(['foreign', 'own-old'])
  })

  // The start answer says no start time, so the tab's own scan starts on the browser's clock; scans of
  // other browsers come with the server's. Its first event says the server's, which it then keeps
  it('takes the start time of its own scan from the server once an event of it says it', async () => {
    server.commandAnswers.set('start', () => startAnswer('own-new'))
    const store = await newStore()
    await store.triggerScan(1)
    const serverStartedAt = '2026-10-21T10:00:00Z'

    serverPushes(runningEvent('own-new', { startedAt: serverStartedAt }))

    expect(store.scanTask?.startedAt).toBe(serverStartedAt)
  })
})

// The browser's clock and the server's can be minutes apart. A start this tab makes is dated by the
// browser until the server knows the scan, and for good when the server refuses it: it must not be
// ordered against the server's times by that date
describe('a start of this tab, when the browser clock is not the server clock', () => {
  const MINUTE_MS = 60_000
  const serverTime = (minutesFromBrowser: number) =>
    new Date(Date.now() + minutesFromBrowser * MINUTE_MS).toISOString()

  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  // A scan of folder 1 this tab ran to its end, dated by the server
  async function storeWithAnEndedScan(startedAt: string) {
    const store = await newStore()
    await store.triggerScan(1)
    serverPushes(
      queuedEvent('job-1', { startedAt }, { origin: own }),
      completedEvent('job-1', {}, { origin: own }),
    )
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
    server.commandAnswers.set('start', () => {
      throw refusal('folder_busy', 'Folder busy')
    })
    return store
  }

  it('shows a refused start though the previous scan is dated later, by a server ahead of the browser', async () => {
    const store = await storeWithAnEndedScan(serverTime(5))

    await store.triggerScan(2)

    expect(store.scanTask).toMatchObject({ rootFolderId: 2, status: 'failed' })
    expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual(['job-1'])
  })

  it('counts a refused start as the latest scan of its folder, not the one before it', async () => {
    const store = await storeWithAnEndedScan(serverTime(5))

    await store.triggerScan(1)

    const [latest] = sessionScansNewestFirst(store.scanTask, store.scanHistory)
    expect(latest).toMatchObject({ rootFolderId: 1, status: 'failed' })
  })

  it('gives way to a newer scan of another tab, though the browser is ahead of the server', async () => {
    const store = await storeWithAnEndedScan(serverTime(-10))
    await store.triggerScan(2)
    expect(store.scanTask).toMatchObject({ status: 'failed' })

    serverPushes(queuedEvent('other-tab', { startedAt: serverTime(-5) }, { origin: ownOtherTab }))

    expect(store.scanTask).toMatchObject({ jobExternalId: 'other-tab' })
  })

  it('gives way to the first scan the tab learns after it, when it knew none', async () => {
    server.commandAnswers.set('start', () => {
      throw refusal('folder_busy', 'Folder busy')
    })
    const store = await newStore()
    await store.triggerScan(2)
    expect(store.scanTask).toMatchObject({ status: 'failed' })

    serverPushes(queuedEvent('other-tab', { startedAt: serverTime(-5) }, { origin: ownOtherTab }))

    expect(store.scanTask).toMatchObject({ jobExternalId: 'other-tab' })
  })
})
