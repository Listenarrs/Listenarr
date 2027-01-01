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
  canceledEvent,
  getRootFolders,
  ownOtherTab,
  queuedEvent,
  resetHarness,
  runningEvent,
  server,
  serverPushes,
  startAnswer,
  own,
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

const BLOCKED_BY = { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:30:00Z' }
const FOLDER_NAME = 'Audiobooks A'

const toastMessages = () => useToast().toasts.map((toast) => toast.message)

// The job ahead of a queued scan still holds it: the server answered the start queued
async function waitingStore() {
  getRootFolders.mockResolvedValue([
    { id: 1, name: FOLDER_NAME, path: '/srv/1' },
    { id: 2, name: 'Audiobooks B', path: '/srv/2' },
  ])
  server.commandAnswers.set('start', () =>
    startAnswer('job-1', { outcome: 'queued', blockedBy: BLOCKED_BY }),
  )
  const store = await newStore()
  await store.triggerScan(1)
  return store
}

// The server started the scan by itself once the job ahead of it ended
const settledByServer = () =>
  serverPushes(runningEvent('job-1', { settledAutomatically: true }, { origin: own }))

// The page tells the user, with a toast, how a scan it settled by itself ended up: the one
// exception to the rule of no toast for a scan
describe('the toast of a Library Import scan the page settled by itself', () => {
  beforeEach(() => {
    resetHarness()
    useToast().toasts.splice(0)
  })
  afterEach(() => disposeStores(getActivePinia()))

  it('says so when the page runs the scan after the job ahead of it in the queue', async () => {
    const store = await waitingStore()
    expect(store.scanTask?.waitingForUser).toBeDefined()

    settledByServer()

    await vi.waitFor(() =>
      expect(toastMessages()).toEqual([
        'Scan of Audiobooks A: settled automatically, started after the other scan',
      ]),
    )
  })

  // Library Import shows it: the wheel of the folder takes the place of the toast
  it('says nothing when Library Import is seen on the folder of the scan', async () => {
    const store = await waitingStore()
    store.setPageShown(true)
    await store.initFromRootFolder(1)
    expect(store.scanTask?.waitingForUser).toBeDefined()

    settledByServer()

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    expect(store.resultsReveal.pendingText).toBe('Scanning Audiobooks A…')
    expect(toastMessages()).toEqual([])
  })

  it("says so when Library Import shows another folder than the scan's", async () => {
    const store = await waitingStore()
    store.setPageShown(true)
    await store.initFromRootFolder(2)
    expect(store.scanTask?.waitingForUser).toBeDefined()

    settledByServer()

    await vi.waitFor(() =>
      expect(toastMessages()).toEqual([
        'Scan of Audiobooks A: settled automatically, started after the other scan',
      ]),
    )
  })

  it('says nothing when the user queued the scan', async () => {
    const store = await waitingStore()
    await store.stopWaitingForUser('job-1')

    serverPushes(runningEvent('job-1', { acknowledgedBy: own }, { origin: own }))

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    expect(toastMessages()).toEqual([])
  })

  it('says nothing when a queued scan ends without ever running', async () => {
    const store = await waitingStore()

    serverPushes(canceledEvent('job-1', { origin: own }))

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('canceled'))
    expect(toastMessages()).toEqual([])
  })

  it('says it once, in the tab that started the scan, not in the other tabs of the browser', async () => {
    getRootFolders.mockResolvedValue([{ id: 1, name: FOLDER_NAME, path: '/srv/1' }])
    const store = await newStore()
    serverPushes(queuedEvent('job-1', { blockedBy: BLOCKED_BY }, { origin: ownOtherTab }))

    serverPushes(runningEvent('job-1', { settledAutomatically: true }, { origin: ownOtherTab }))

    expect(store.scanTask?.status).toBe('running')
    expect(toastMessages()).toEqual([])
  })
})
