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
import { useToast } from '@/services/toastService'
import {
  disposeStores,
  newStore,
  own,
  resetHarness,
  runningEvent,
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

const blockedBy = (status: string) => ({
  rootFolderPath: '/srv/1',
  startedAt: '2026-10-21T10:30:00Z',
  status,
})

async function queuedBehind(status: string) {
  server.commandAnswers.set('start', () =>
    startAnswer('job-1', { outcome: 'queued', blockedBy: blockedBy(status) }),
  )
  const store = await newStore()
  await store.triggerScan(1)
  return store
}

// The user canceled a scan and started another at once: the worker may still be inside the canceled one,
// so the new start is queued behind it. That is no question for the user: the scan runs on its own when the
// worker leaves the canceled one
describe('a scan queued behind a scan that already ended', () => {
  beforeEach(() => {
    resetHarness()
    useToast().toasts.splice(0)
  })
  afterEach(() => disposeStores(getActivePinia()))

  it.each([
    ['Canceled', 'canceled'],
    ['Failed', 'failed'],
  ])(
    'asks nothing of the user when the scan ahead was %s, and says what it waits for',
    async (status, endedAs) => {
      const store = await queuedBehind(status)

      expect(store.scanTask).toMatchObject({ status: 'queued', waitingForStop: { endedAs } })
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.waitingAnsweredFor).toBeNull()
      expect(store.scanTaskActive).toBe(true)
    },
  )

  it('still asks the user when the scan ahead really runs', async () => {
    for (const status of ['Processing', 'Queued']) {
      resetHarness()
      const store = await queuedBehind(status)

      expect(store.scanTask?.waitingForUser).toBeDefined()
      expect(store.scanTask?.waitingForStop).toBeUndefined()
      disposeStores(getActivePinia())
    }
  })

  it('still asks when the server says nothing of the status of the scan ahead (an older server)', async () => {
    server.commandAnswers.set('start', () =>
      startAnswer('job-1', {
        outcome: 'queued',
        blockedBy: { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:30:00Z' },
      }),
    )
    const store = await newStore()
    await store.triggerScan(1)

    expect(store.scanTask?.waitingForUser).toBeDefined()
  })

  it('runs on its own without telling the user it settled by itself', async () => {
    const store = await queuedBehind('Canceled')

    serverPushes(runningEvent('job-1', { settledAutomatically: true }, { origin: own }))

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    expect(store.scanTask?.waitingForStop).toBeUndefined()
    expect(useToast().toasts.map((toast) => toast.message)).toEqual([])
  })
})
