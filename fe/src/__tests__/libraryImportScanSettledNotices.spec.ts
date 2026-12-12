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
  completed,
  disposeStores,
  httpError,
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
async function waitingStore(reason: 'joined' | 'queued') {
  if (reason === 'queued') serverSays(queued)
  useRootFoldersStore().folders = [{ id: 1, name: FOLDER_NAME, path: '/srv/1' }] as never
  scanUnmatchedFiles.mockResolvedValueOnce({
    jobExternalId: reason === 'joined' ? 'other-job' : 'job-1',
    outcome: reason,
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

  it.each([
    [
      'joins the results of the scan it joined',
      'joined',
      (jobExternalId: string) => completed(jobExternalId, '/srv/1/A.mp3'),
      "Scan of Audiobooks A: settled automatically, joined the other scan's results",
    ],
    [
      'starts its own scan when the one it joined failed',
      'joined',
      endedAs('Failed'),
      'Scan of Audiobooks A: settled automatically, the other scan failed: started your own',
    ],
    [
      'starts its own scan when the one it joined was canceled',
      'joined',
      endedAs('Canceled'),
      'Scan of Audiobooks A: settled automatically, the other scan was canceled: started your own',
    ],
    [
      'starts its own scan when the server no longer knows the one it joined',
      'joined',
      () => {
        throw httpError(404)
      },
      'Scan of Audiobooks A: settled automatically, the other scan is no longer known to the server: started your own',
    ],
    [
      'runs after the job ahead of it in the queue',
      'queued',
      running,
      'Scan of Audiobooks A: settled automatically, started after the other scan',
    ],
  ] as const)('says so when the page %s', async (_, reason, answer, message) => {
    const store = await waitingStore(reason)
    await vi.waitFor(() => expect(store.scanTask?.waitingForUser).toBeDefined())
    const followed = store.scanTask!.jobExternalId
    serverSays(answer)

    scanEnds(followed)

    await vi.waitFor(() => expect(toastMessages()).toEqual([message]))
  })

  // The toast says the scan settled: not before it did
  it('says nothing when the results of the scan it joined cannot be read', async () => {
    const store = await waitingStore('joined')
    serverSays((jobExternalId) => ({ jobExternalId, status: 'Completed', items: [null] }))

    scanEnds('other-job')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
    expect(toastMessages()).toEqual([])
  })

  it('says nothing when the user decided to follow or wait', async () => {
    const store = await waitingStore('joined')
    await store.stopWaitingForUser('other-job')

    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
    scanEnds('other-job')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
    expect(toastMessages()).toEqual([])
  })

  it('says nothing when a queued scan ends without ever running', async () => {
    const store = await waitingStore('queued')
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

    serverSays(endedAs('Canceled'))
    scanEnds('job-1')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('canceled'))
    expect(toastMessages()).toEqual([])
  })

  it('says it once, in the tab that settled the scan, not in every tab', async () => {
    useRootFoldersStore().folders = [{ id: 1, name: FOLDER_NAME, path: '/srv/1' }] as never
    const { firstTab, secondTab } = await twoTabs()
    scanUnmatchedFiles.mockResolvedValueOnce({
      jobExternalId: 'other-job',
      outcome: 'joined',
      blockedBy: BLOCKED_BY,
    })
    await firstTab.triggerScan(1)
    secondTab.checkScanResults()
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))

    scanEnds('other-job')

    await vi.waitFor(() => expect(firstTab.scanTask?.status).toBe('done'))
    await vi.waitFor(() => expect(secondTab.scanTask?.status).toBe('done'))
    expect(toastMessages()).toHaveLength(1)
  })
})
