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

    const answer = await registeredHandler().resync()

    expect(rootFolders.load).toHaveBeenCalledOnce()
    expect(service.query).toHaveBeenCalledWith('UnmatchedScan', 'list', {})
    expect(answer.latestEventId).toBe(`${BOOT}-1`)
    expect(store.jobs).toHaveLength(1)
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

  it('does not start by itself on a sign-in when the app never asked for it', async () => {
    useScanJobsStore()
    auth.user.authenticated = false
    await Promise.resolve()

    auth.user.authenticated = true
    await Promise.resolve()

    expect(service.start).not.toHaveBeenCalled()
  })
})
