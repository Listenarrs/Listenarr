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
import { useRootFoldersStore } from '@/stores/rootFolders'
import {
  disposeStores,
  newStore,
  queued,
  resetHarness,
  running,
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
const FOLDER_NAME = 'Audiobooks A'

const toastMessages = () => useToast().toasts.map((toast) => toast.message)

// The job ahead of a queued scan still holds it: the server answers queued until the test says more
async function waitingStore() {
  serverSays(queued)
  useRootFoldersStore().folders = [{ id: 1, name: FOLDER_NAME, path: '/srv/1' }] as never
  scanUnmatchedFiles.mockResolvedValueOnce({
    jobExternalId: 'job-1',
    outcome: 'queued',
    blockedBy: BLOCKED_BY,
  })
  const store = await newStore()
  await store.triggerScan(1)
  return store
}

const endedAs = (status: string) => (jobExternalId: string) => ({
  jobExternalId,
  status,
  items: [],
})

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
    await vi.waitFor(() => expect(store.scanTask?.waitingForUser).toBeDefined())
    serverSays(running)

    scanEnds('job-1')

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
    await vi.waitFor(() => expect(store.scanTask?.waitingForUser).toBeDefined())
    serverSays(running)

    scanEnds('job-1')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    expect(store.resultsReveal.pendingText).toBe('Scanning Audiobooks A…')
    expect(toastMessages()).toEqual([])
  })

  it("says so when Library Import shows another folder than the scan's", async () => {
    const store = await waitingStore()
    useRootFoldersStore().folders = [
      { id: 1, name: FOLDER_NAME, path: '/srv/1' },
      { id: 2, name: 'Audiobooks B', path: '/srv/2' },
    ] as never
    store.setPageShown(true)
    await store.initFromRootFolder(2)
    await vi.waitFor(() => expect(store.scanTask?.waitingForUser).toBeDefined())
    serverSays(running)

    scanEnds('job-1')

    await vi.waitFor(() =>
      expect(toastMessages()).toEqual([
        'Scan of Audiobooks A: settled automatically, started after the other scan',
      ]),
    )
  })

  it('says nothing when the user queued the scan', async () => {
    const store = await waitingStore()
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))
    await store.stopWaitingForUser('job-1')

    serverSays(running)
    scanEnds('job-1')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    expect(toastMessages()).toEqual([])
  })

  it('says nothing when a queued scan ends without ever running', async () => {
    const store = await waitingStore()
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

    serverSays(endedAs('Canceled'))
    scanEnds('job-1')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('canceled'))
    expect(toastMessages()).toEqual([])
  })

  it('says it once, in the tab that settled the scan, not in every tab', async () => {
    useRootFoldersStore().folders = [{ id: 1, name: FOLDER_NAME, path: '/srv/1' }] as never
    const { firstTab, secondTab } = await twoTabs()
    serverSays(queued)
    scanUnmatchedFiles.mockResolvedValueOnce({
      jobExternalId: 'job-1',
      outcome: 'queued',
      blockedBy: BLOCKED_BY,
    })
    await firstTab.triggerScan(1)
    secondTab.checkScanResults()
    serverSays(running)

    scanEnds('job-1')

    await vi.waitFor(() => expect(firstTab.scanTask?.status).toBe('running'))
    await vi.waitFor(() => expect(secondTab.scanTask?.status).toBe('running'))
    expect(toastMessages()).toHaveLength(1)
  })
})
