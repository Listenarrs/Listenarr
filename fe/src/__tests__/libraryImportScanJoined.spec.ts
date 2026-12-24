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
  completedEvent,
  disposeStores,
  failedEvent,
  getUnmatchedResults,
  newStore,
  otherBrowser,
  own,
  reconnect,
  resetHarness,
  resultsOf,
  runningEvent,
  saveTask,
  savedScan,
  scanEvent,
  scanUnmatchedFiles,
  serverPushes,
} from './support/libraryImportScanHarness'
import {
  jobStartsOf,
  pageShowingFolder1,
  toastMessages,
} from './support/libraryImportNewerResultsHelpers'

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

// What the server says of the scan another browser ran that this browser joined: its origin, and this
// browser among those who joined it
const joinedBy = { origin: otherBrowser }
const joiners = { joinedBy: [own] }

describe('a Library Import start answered joined', () => {
  beforeEach(() => {
    resetHarness()
    useToast().toasts.splice(0)
  })
  afterEach(() => disposeStores(getActivePinia()))

  // The server answers the click with the scan of the folder another browser started
  async function joinedStore() {
    const store = await pageShowingFolder1()
    jobStartsOf('other-job')
    scanUnmatchedFiles.mockResolvedValueOnce({
      jobExternalId: 'other-job',
      outcome: 'joined',
      origin: otherBrowser,
      joinedBy: [own],
    })
    await store.triggerScan(1)
    return store
  }

  it('follows the scan it joined, not the refusal of the start before it, though the refusal is newer', async () => {
    const store = await pageShowingFolder1()
    scanUnmatchedFiles.mockRejectedValueOnce(
      Object.assign(new Error('The folder is not readable'), {
        code: 'root_folder_scan_unavailable',
      }),
    )
    await store.triggerScan(1)
    expect(store.scanTask?.status).toBe('failed')
    jobStartsOf('other-job')
    scanUnmatchedFiles.mockResolvedValueOnce({
      jobExternalId: 'other-job',
      outcome: 'joined',
      origin: otherBrowser,
      joinedBy: [own],
    })

    await store.triggerScan(1)

    expect(store.scanTask).toMatchObject({ jobExternalId: 'other-job', status: 'running' })
  })

  it('follows the scan at once, with nothing to decide', async () => {
    const store = await joinedStore()

    expect(store.scanTask).toMatchObject({
      jobExternalId: 'other-job',
      status: 'running',
      joined: true,
    })
    expect(store.scanTask?.waitingForUser).toBeUndefined()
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
    saveTask(savedScan({ jobExternalId: 'other-job', joined: true, startedElsewhere: true }))

    const reloaded = await newStore()
    await reconnect()
    await flushPromises()

    expect(reloaded.scanTask).toMatchObject({ jobExternalId: 'other-job', joined: true })
    expect(toastMessages()).toEqual([])
  })

  it('takes its results at its end, and says nothing was settled', async () => {
    const store = await joinedStore()
    getUnmatchedResults.mockResolvedValue(resultsOf('/srv/1/B.mp3'))

    serverPushes(completedEvent('other-job', 1, joiners, joinedBy))
    await flushPromises()

    expect(store.scanTask?.status).toBe('done')
    expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    expect(Object.keys(store.items)).toEqual(['/srv/1/B.mp3'])
  })

  it.each([
    [
      'failed',
      () => failedEvent('other-job', { errorReason: 'folder-changed', ...joiners }, joinedBy),
    ],
    ['canceled', () => scanEvent('other-job', { status: 'Canceled', ...joiners }, joinedBy)],
    ['replaced', () => scanEvent('other-job', { status: 'Replaced', ...joiners }, joinedBy)],
    ['expired', () => scanEvent('other-job', { status: 'Expired', ...joiners }, joinedBy)],
  ])('ends %s as the joined scan ended, with no scan of its own', async (status, event) => {
    const store = await joinedStore()

    serverPushes(event())

    expect(store.scanTask?.status).toBe(status)
    expect(store.scanTask?.jobExternalId).toBe('other-job')
    expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
  })

  // Its rows can't be built: it ends failed
  it('ends failed when the results of the joined scan cannot be read', async () => {
    const store = await joinedStore()
    getUnmatchedResults.mockResolvedValue({ status: 'Completed', items: [null] })

    serverPushes(completedEvent('other-job', 1, joiners, joinedBy))
    await flushPromises()

    expect(store.scanTask?.status).toBe('failed')
  })

  it('follows the joined scan from queued to running', async () => {
    const store = await joinedStore()
    serverPushes(scanEvent('other-job', { status: 'Queued', ...joiners }, joinedBy))
    expect(store.scanTask?.status).toBe('queued')

    serverPushes(runningEvent('other-job', joiners, joinedBy))

    expect(store.scanTask?.status).toBe('running')
    expect(store.scanTask?.waitingForUser).toBeUndefined()
  })

  it('keeps no id of its own: the scan the server lists as joined is just the joined one', async () => {
    saveTask(
      savedScan({
        jobExternalId: 'other-job',
        joined: true,
        startedElsewhere: true,
        status: 'failed',
      }),
    )
    const store = await newStore()

    await reconnect()

    expect(store.scanTask).toMatchObject({ jobExternalId: 'other-job', status: 'failed' })
    expect(scanUnmatchedFiles).not.toHaveBeenCalled()
  })
})
