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
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import type { JobTypeHandler } from '@/services/jobEvents/jobEventTypes'

const service = vi.hoisted(() => ({
  registerType: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  command: vi.fn(),
  query: vi.fn(),
  requestResync: vi.fn(),
}))
vi.mock('@/services/jobEvents', () => ({ getJobEventService: () => service }))
vi.mock('@/services/jobEvents/jobEventIdentity', () => ({
  getBrowserId: () => 'browser-own',
  getSessionId: () => 'tab-own',
}))

const auth = reactive({ user: { authenticated: true } })
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))

const rootFolders = vi.hoisted(() => ({
  folders: [] as Array<{ id: number; name: string; path: string }>,
  loadFailed: false,
  loading: false,
  load: vi.fn(),
}))
vi.mock('@/stores/rootFolders', () => ({ useRootFoldersStore: () => rootFolders }))

import { useScanJobsStore } from '@/stores/scanJobs'

const BOOT = 1_765_700_000_000

function registeredHandler(): JobTypeHandler {
  return service.registerType.mock.calls[0]![1] as JobTypeHandler
}

describe('the scan jobs of the app', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    sessionStorage.clear()
    vi.clearAllMocks()
    rootFolders.folders = [{ id: 1, name: 'Incoming', path: '/incoming' }]
    rootFolders.loadFailed = false
    rootFolders.loading = false
    rootFolders.load.mockImplementation(async () => undefined)
    auth.user.authenticated = true
  })

  // Each test's stores stop watching the sign-in the next one changes
  afterEach(() => {
    const stores = (getActivePinia() as unknown as { _s: Map<string, { $dispose: () => void }> })._s
    stores.forEach((store) => store.$dispose())
  })

  it('registers the UnmatchedScan type with the job event service, once', () => {
    useScanJobsStore()
    useScanJobsStore()

    expect(service.registerType).toHaveBeenCalledOnce()
    expect(service.registerType.mock.calls[0]![0]).toBe('UnmatchedScan')
  })

  it('hands the events of the service to its scan model', () => {
    const store = useScanJobsStore()

    registeredHandler().applyEvent({
      jobType: 'UnmatchedScan',
      jobExternalId: 'scan-a',
      eventId: `${BOOT}-0`,
      triggeredBy: null,
      origin: { browserId: 'browser-own', sessionId: 'tab-own' },
      lastChangeBy: null,
      payload: {
        status: 'Queued',
        rootFolderPath: '/incoming/',
        startedAt: '2026-12-14T10:00:00Z',
        joinedBy: [],
        acknowledgedBy: null,
      },
    })

    // The folder is found whatever the slashes at the end
    expect(store.jobs.map((job) => [job.jobExternalId, job.rootFolderId])).toEqual([['scan-a', 1]])
  })

  it('loads the root folders before it fetches the scans, when the page has none yet', async () => {
    rootFolders.folders = []
    rootFolders.load.mockImplementation(async () => {
      rootFolders.folders = [{ id: 1, name: 'Incoming', path: '/incoming' }]
    })
    service.query.mockResolvedValue({
      jobs: [
        {
          jobExternalId: 'scan-a',
          rootFolderPath: '/incoming',
          status: 'Completed',
          enqueuedAt: '2026-12-14T09:00:00Z',
          eventId: `${BOOT}-1`,
          origin: null,
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: null,
        },
      ],
      latestEventId: `${BOOT}-1`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    const store = useScanJobsStore()

    const answer = await registeredHandler().resync(() => true)

    expect(rootFolders.load).toHaveBeenCalledOnce()
    expect(service.query).toHaveBeenCalledWith('UnmatchedScan', 'list', {})
    expect(answer.latestEventId).toBe(`${BOOT}-1`)
    expect(store.jobs).toHaveLength(1)
  })

  // The root folders store answers a failed load with an empty list: the scans of a list fetched with no
  // folder would all be dropped, and the resync would count as a success
  it('fails the sync, and keeps the scans it has, when the root folders could not be loaded', async () => {
    rootFolders.folders = []
    rootFolders.load.mockImplementation(async () => {
      rootFolders.loadFailed = true
    })
    service.query.mockResolvedValue({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    const store = useScanJobsStore()

    await expect(registeredHandler().resync(() => true)).rejects.toThrow('root folders')

    expect(service.query).not.toHaveBeenCalled()
    expect(store.jobs).toHaveLength(0)
    expect(store.synced).toBe(true)
  })

  // A load another page makes supersedes ours: the store then keeps the old outcome until that load ends
  // (a failure, here, that the newer load is about to mend)
  it('does not fail the sync for a load that another page superseded', async () => {
    rootFolders.folders = []
    rootFolders.loadFailed = true
    rootFolders.load
      .mockImplementationOnce(async () => {
        rootFolders.loading = true
      })
      .mockImplementationOnce(async () => {
        rootFolders.folders = [{ id: 1, name: 'Incoming', path: '/incoming' }]
        rootFolders.loadFailed = false
        rootFolders.loading = false
      })
    service.query.mockResolvedValue({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    useScanJobsStore()

    await expect(registeredHandler().resync(() => true)).resolves.toMatchObject({
      bootTimestamp: BOOT,
    })
  })

  it('forgets its scans when the service says it stopped (the user signed out)', () => {
    const store = useScanJobsStore()
    registeredHandler().applyEvent({
      jobType: 'UnmatchedScan',
      jobExternalId: 'scan-a',
      eventId: `${BOOT}-0`,
      triggeredBy: null,
      origin: { browserId: 'browser-own', sessionId: 'tab-own' },
      lastChangeBy: null,
      payload: {
        status: 'Queued',
        rootFolderPath: '/incoming',
        startedAt: '2026-12-14T10:00:00Z',
        joinedBy: [],
        acknowledgedBy: null,
      },
    })

    registeredHandler().onStop?.()

    expect(store.jobs).toHaveLength(0)
  })

  it('does not tell the pages the scans were fetched when a sign-out overtook the fetch', async () => {
    service.query.mockResolvedValue({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    const store = useScanJobsStore()
    const fetched = vi.fn()
    store.onResynced(fetched)

    await registeredHandler().resync(() => false)

    expect(fetched).not.toHaveBeenCalled()
  })

  it('loads the root folders again for an event of a folder another browser added', async () => {
    rootFolders.load.mockImplementation(async () => {
      rootFolders.folders = [
        { id: 1, name: 'Incoming', path: '/incoming' },
        { id: 3, name: 'Music', path: '/music' },
      ]
    })
    const store = useScanJobsStore()

    registeredHandler().applyEvent({
      jobType: 'UnmatchedScan',
      jobExternalId: 'scan-m',
      eventId: `${BOOT}-0`,
      triggeredBy: null,
      origin: { browserId: 'browser-other', sessionId: 'tab-x' },
      lastChangeBy: null,
      payload: {
        status: 'Queued',
        rootFolderPath: '/music',
        startedAt: '2026-12-14T10:00:00Z',
        joinedBy: [],
        acknowledgedBy: null,
      },
    })

    await vi.waitFor(() => expect(store.jobs).toHaveLength(1))
    expect(store.jobs[0]).toMatchObject({ jobExternalId: 'scan-m', rootFolderId: 3 })
    expect(rootFolders.load).toHaveBeenCalledOnce()
  })

  it('tells the service to resync when it could not learn a scan', async () => {
    service.query.mockRejectedValue(new Error('list down'))
    useScanJobsStore()

    registeredHandler().applyEvent({
      jobType: 'UnmatchedScan',
      jobExternalId: 'scan-x',
      eventId: `${BOOT}-5`,
      triggeredBy: null,
      origin: null,
      lastChangeBy: null,
      payload: { status: 'Processing' },
    })

    await vi.waitFor(() =>
      expect(service.requestResync).toHaveBeenCalledWith('UnmatchedScan', expect.any(String)),
    )
  })

  it('sends its commands through the service, for its type', async () => {
    service.command.mockResolvedValue({
      jobExternalId: 'new-id',
      outcome: 'started',
      eventId: `${BOOT}-2`,
      origin: { browserId: 'browser-own', sessionId: 'tab-own' },
      joinedBy: [],
      acknowledgedBy: null,
      lastChangeBy: null,
    })
    const store = useScanJobsStore()

    await store.start(1)

    expect(service.command).toHaveBeenCalledWith(
      'UnmatchedScan',
      'start',
      expect.objectContaining({ rootFolderId: 1 }),
    )
  })

  it('starts the service once the app says so', () => {
    const store = useScanJobsStore()

    store.startSyncing()

    expect(service.start).toHaveBeenCalledOnce()
  })

  it('stops listening when the user signs out, and starts again when they sign in', async () => {
    const store = useScanJobsStore()
    store.startSyncing()
    service.start.mockClear()

    auth.user.authenticated = false
    await Promise.resolve()
    expect(service.stop).toHaveBeenCalledOnce()

    auth.user.authenticated = true
    await Promise.resolve()
    expect(service.start).toHaveBeenCalledOnce()
  })

  // The page may be opened signed out (or with an expired session) and signed in from the login page,
  // with no reload: the app never asks again then
  it('starts on a sign-in that comes after a page loaded signed out', async () => {
    auth.user.authenticated = false
    useScanJobsStore()
    await Promise.resolve()

    auth.user.authenticated = true
    await Promise.resolve()

    expect(service.start).toHaveBeenCalledOnce()
  })

  it('does not load the root folders again when the page has them', async () => {
    service.query.mockResolvedValue({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    useScanJobsStore()

    await registeredHandler().resync(() => true)

    expect(rootFolders.load).not.toHaveBeenCalled()
  })

  it('stops and starts again for a sign-out and a sign-in made in the same task', () => {
    const store = useScanJobsStore()
    store.startSyncing()
    service.start.mockClear()

    auth.user.authenticated = false
    auth.user.authenticated = true

    expect(service.stop).toHaveBeenCalledOnce()
    expect(service.start).toHaveBeenCalledOnce()
  })

  it("asks the server for a folder's saved results and for a scan's results, through the service", async () => {
    service.query.mockResolvedValueOnce({ items: [], lastScannedAt: null })
    service.query.mockResolvedValueOnce({ status: 'Completed', items: [] })
    const store = useScanJobsStore()

    const saved = await store.folderResults(3)
    const scan = await store.results('scan-a')

    expect(service.query).toHaveBeenNthCalledWith(1, 'UnmatchedScan', 'folderResults', {
      rootFolderId: 3,
    })
    expect(service.query).toHaveBeenNthCalledWith(2, 'UnmatchedScan', 'results', {
      jobExternalId: 'scan-a',
    })
    expect(saved).toEqual({ items: [], lastScannedAt: null })
    expect(scan).toEqual({ status: 'Completed', items: [] })
  })

  it('tells the stores that listen once a resync of the scans is done, and not when it failed', async () => {
    const store = useScanJobsStore()
    const resynced = vi.fn()
    store.onResynced(resynced)
    service.query.mockResolvedValueOnce({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })

    await registeredHandler().resync(() => true)
    expect(resynced).toHaveBeenCalledOnce()

    service.query.mockRejectedValueOnce(new Error('down'))
    await expect(registeredHandler().resync(() => true)).rejects.toThrow('down')
    expect(resynced).toHaveBeenCalledOnce()
  })

  it('tells the listeners whether a resync was the first one of the tab', async () => {
    const store = useScanJobsStore()
    const resynced = vi.fn()
    store.onResynced(resynced)
    service.query.mockResolvedValue({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })

    await registeredHandler().resync(() => true)
    await registeredHandler().resync(() => true)

    expect(resynced.mock.calls).toEqual([[true], [false]])
  })

  it('says when the scans were fetched for the first time, whether or not the server answered', async () => {
    const store = useScanJobsStore()
    let synced = false
    void store.whenSynced().then(() => (synced = true))
    await Promise.resolve()
    expect(synced).toBe(false)

    service.query.mockRejectedValueOnce(new Error('down'))
    await expect(registeredHandler().resync(() => true)).rejects.toThrow('down')
    await Promise.resolve()

    expect(synced).toBe(true)
  })

  it('has the scans synced already for whoever asks after the first fetch', async () => {
    const store = useScanJobsStore()
    service.query.mockResolvedValueOnce({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    await registeredHandler().resync(() => true)

    await expect(store.whenSynced()).resolves.toBeUndefined()
  })

  describe('at sign-out, the scans are no longer fetched', () => {
    const emptyList = {
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }

    it("reads as not synced again, until the next user's first fetch", async () => {
      const store = useScanJobsStore()
      service.query.mockResolvedValue(emptyList)
      await registeredHandler().resync(() => true)
      expect(store.synced).toBe(true)

      registeredHandler().onStop?.()
      let synced = false
      void store.whenSynced().then(() => (synced = true))
      await Promise.resolve()

      expect(store.synced).toBe(false)
      expect(synced).toBe(false)
      await registeredHandler().resync(() => true)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(synced).toBe(true)
    })

    // A page waiting for the first fetch is not left hanging on a promise nobody settles any more
    it('lets a page that waited for the first fetch go on when the user signs out', async () => {
      const store = useScanJobsStore()
      let went = false
      void store.whenSynced().then(() => (went = true))
      await Promise.resolve()
      expect(went).toBe(false)

      registeredHandler().onStop?.()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(went).toBe(true)
    })

    it("tells the pages the next user's first fetch is a first one", async () => {
      const store = useScanJobsStore()
      const resynced = vi.fn()
      store.onResynced(resynced)
      service.query.mockResolvedValue(emptyList)
      await registeredHandler().resync(() => true)

      registeredHandler().onStop?.()
      await registeredHandler().resync(() => true)

      expect(resynced.mock.calls).toEqual([[true], [true]])
    })

    it('is not marked synced by a fetch that was on its way when the user signed out', async () => {
      const store = useScanJobsStore()
      let answer: () => void = () => undefined
      service.query.mockImplementation(
        () => new Promise((resolve) => (answer = () => resolve(emptyList))),
      )
      const fetching = registeredHandler().resync(() => false)
      await Promise.resolve()

      registeredHandler().onStop?.()
      answer()
      await fetching

      expect(store.synced).toBe(false)
    })
  })
})
