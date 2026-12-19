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
  saveHistory,
  savedScan,
  saveTask,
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
})
