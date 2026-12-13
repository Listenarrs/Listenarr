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
import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { useToast } from '@/services/toastService'
import {
  completed,
  disposeStores,
  getUnmatchedScanStatus,
  httpError,
  newStore,
  queued,
  resetHarness,
  running,
  saveTask,
  savedScan,
  savedTask,
  scanEnds,
  scanUnmatchedFiles,
  serverSays,
} from './support/libraryImportScanHarness'
import { pageShowingFolder1, toastMessages } from './support/libraryImportNewerResultsHelpers'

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

const endedAs =
  (status: string, extra: object = {}) =>
  (jobExternalId: string) => ({ jobExternalId, status, items: [], ...extra })

describe('a Library Import start answered joined', () => {
  beforeEach(() => {
    resetHarness()
    useToast().toasts.splice(0)
  })
  afterEach(() => disposeStores(getActivePinia()))

  // The server answers the click with the scan of the folder another browser started
  async function joinedStore() {
    const store = await pageShowingFolder1()
    scanUnmatchedFiles.mockResolvedValueOnce({
      jobExternalId: 'other-job',
      outcome: 'joined',
      blockedBy: { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:30:00Z' },
    })
    await store.triggerScan(1)
    return store
  }

  it('follows the scan at once, with nothing to decide', async () => {
    const store = await joinedStore()

    expect(store.scanTask).toMatchObject({
      jobExternalId: 'other-job',
      status: 'running',
      joined: true,
    })
    expect(store.scanTask?.waitingForUser).toBeUndefined()
    expect(savedTask()?.waitingForUser).toBeUndefined()
    expect(store.waitingAnsweredFor).toBeNull()
    expect(store.scanTaskActive).toBe(true)
  })

  // The wheel of the results area says whose scan it follows: no toast
  it('says whose scan it follows in the wheel, with no toast', async () => {
    const store = await joinedStore()

    expect(store.resultsReveal.pending).toBe(true)
    expect(store.resultsReveal.pendingText).toBe(
      'Following the scan another browser started on Folder 1…',
    )
    expect(toastMessages()).toEqual([])
  })

  it('does not tell it again to a page that finds the joined scan after a reload', async () => {
    const closedTab = await joinedStore()
    closedTab.$dispose()
    useToast().toasts.splice(0)
    setActivePinia(createPinia())

    const reloaded = await newStore()
    reloaded.checkScanResults()
    await flushPromises()

    expect(reloaded.scanTask).toMatchObject({ jobExternalId: 'other-job', joined: true })
    expect(toastMessages()).toEqual([])
  })

  it('takes its results at its end, and says nothing was settled', async () => {
    const store = await joinedStore()

    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/B.mp3'))
    scanEnds('other-job')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
    expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    expect(Object.keys(store.items)).toEqual(['/srv/1/B.mp3'])
  })

  it.each([
    ['Failed', 'failed', { errorReason: 'folder-changed' }],
    ['Canceled', 'canceled', {}],
    ['Replaced', 'replaced', {}],
    ['Expired', 'expired', {}],
  ])(
    'ends %s as the joined scan ended, with no scan of its own',
    async (serverStatus, status, extra) => {
      const store = await joinedStore()
      serverSays(endedAs(serverStatus, extra))

      scanEnds('other-job')

      await vi.waitFor(() => expect(store.scanTask?.status).toBe(status))
      expect(store.scanTask?.jobExternalId).toBe('other-job')
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    },
  )

  it('turns invalid, with no scan of its own, when the server no longer knows it', async () => {
    const store = await joinedStore()
    getUnmatchedScanStatus.mockRejectedValue(httpError(404))

    scanEnds('other-job')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('invalid'))
    expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
  })

  // Its rows can't be built: it ends failed
  it('ends failed when the results of the joined scan cannot be read', async () => {
    const store = await joinedStore()
    serverSays((jobExternalId) => ({ jobExternalId, status: 'Completed', items: [null] }))

    scanEnds('other-job')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
  })

  it('follows the joined scan from queued to running', async () => {
    serverSays(queued)
    const store = await joinedStore()
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('queued'))

    serverSays(running)
    scanEnds('other-job')

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    expect(store.scanTask?.waitingForUser).toBeUndefined()
  })

  it('keeps no id of its own: the scan found saved by another tab is just the joined one', async () => {
    saveTask(savedScan({ jobExternalId: 'other-job', joined: true }))
    serverSays(endedAs('Failed'))
    const store = await newStore()

    store.checkScanResults()

    await vi.waitFor(() => expect(store.scanTask?.status).toBe('failed'))
    expect(scanUnmatchedFiles).not.toHaveBeenCalled()
  })
})
