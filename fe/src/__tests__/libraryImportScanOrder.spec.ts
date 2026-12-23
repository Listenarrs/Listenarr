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
import {
  disposeStores,
  newStore,
  reconnect,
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
