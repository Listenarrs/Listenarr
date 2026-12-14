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
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { reactive } from 'vue'
import { flushPromises } from '@vue/test-utils'
import type { ScanJob } from '@/stores/libraryImportScanJobs'

const own = { browserId: 'browser-own', sessionId: 'tab-own' }
const other = { browserId: 'browser-other', sessionId: 'tab-x' }

const scanJobs = reactive({ jobs: [] as ScanJob[], cancel: vi.fn() })
vi.mock('@/stores/scanJobs', () => ({ useScanJobsStore: () => scanJobs }))
vi.mock('@/services/jobEvents/jobEventIdentity', () => ({
  getBrowserId: () => own.browserId,
  getSessionId: () => own.sessionId,
}))
vi.mock('@/services/jobEvents', () => ({
  getInternalChannel: () => ({ send: vi.fn(), onEvent: () => () => undefined, close: vi.fn() }),
}))
vi.mock('@/stores/rootFolders', () => ({
  useRootFoldersStore: () => ({
    folders: [
      { id: 1, name: 'Folder 1', path: '/srv/1' },
      { id: 2, name: 'Folder 2', path: '/srv/2' },
    ],
  }),
}))
const libraryImport = reactive({ resultsSeen: true, rootFolderId: 1 as number | null })
vi.mock('@/stores/libraryImport', () => ({ useLibraryImportStore: () => libraryImport }))

import { useJobsStore } from '@/stores/jobs'
import { JOBS_MENU_READ_STORAGE_KEY, toMenuSections } from '@/utils/jobDisplay'
import { useMenuReadState } from '@/composables/useMenuReadState'

// A scan per test: what the cog read is kept for the life of the tab, so the tests share it
let scanCount = 0
function scan(overrides: Partial<ScanJob> = {}): ScanJob {
  return {
    jobExternalId: `scan-${scanCount}`,
    rootFolderId: 1,
    rootFolderPath: '/srv/1',
    status: 'queued',
    startedAt: '2026-12-14T10:00:00Z',
    finishedAt: null,
    itemCount: null,
    warningCount: null,
    error: null,
    errorReason: null,
    replacedBy: null,
    blockedBy: null,
    waitedBehind: null,
    foundAtOpen: false,
    settledAutomatically: false,
    origin: own,
    joinedBy: [],
    acknowledgedBy: null,
    lastChangeBy: null,
    eventId: '1-1',
    lastChangeOwn: false,
    canceling: false,
    ...overrides,
  }
}

// What the cog's badge counts in this tab
// The cog reads what is shown as the watchers ran: after the model changed
const cogUnread = async () => {
  await flushPromises()
  const items = toMenuSections(useJobsStore().notificationJobs).flatMap((section) => section.items)
  return useMenuReadState(JOBS_MENU_READ_STORAGE_KEY).unreadCount(items)
}

// A scan watched on the results area is not news in the cog: the user sees it there (the wheel, the
// reveal). A scan nobody sees, or of another folder than the one shown, is news as ever
describe('a scan of the folder shown on Library Import, in a visible tab, is not unread in the cog', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    sessionStorage.clear()
    scanCount += 1
    scanJobs.jobs = []
    libraryImport.resultsSeen = true
    libraryImport.rootFolderId = 1
  })

  it("counts none of this browser's own scan of the folder shown, queued, running or done", async () => {
    useJobsStore()

    scanJobs.jobs = [scan({ status: 'queued' })]
    expect(await cogUnread()).toBe(0)
    scanJobs.jobs = [scan({ status: 'running' })]
    expect(await cogUnread()).toBe(0)
    scanJobs.jobs = [scan({ status: 'done', itemCount: 2 })]

    expect(useJobsStore().jobs[0]?.status).toBe('done')
    expect(await cogUnread()).toBe(0)
  })

  it('counts none of the changes of a scan another browser ran on the folder shown', async () => {
    useJobsStore()

    scanJobs.jobs = [scan({ origin: other, status: 'running' })]
    expect(useJobsStore().jobs).toHaveLength(1)
    expect(await cogUnread()).toBe(0)

    scanJobs.jobs = [scan({ origin: other, status: 'done', itemCount: 2 })]
    expect(await cogUnread()).toBe(0)
  })

  it('counts the scan of a tab nobody sees, and reads it when the tab is seen again', async () => {
    useJobsStore()
    libraryImport.resultsSeen = false

    scanJobs.jobs = [scan({ origin: other, status: 'running' })]
    expect(await cogUnread()).toBe(1)

    libraryImport.resultsSeen = true
    expect(await cogUnread()).toBe(0)
  })

  it('counts the scan while Library Import is not the page open, and reads it when it is again', async () => {
    useJobsStore()
    libraryImport.resultsSeen = false
    libraryImport.rootFolderId = null

    scanJobs.jobs = [scan({ origin: other, status: 'running' })]
    expect(await cogUnread()).toBe(1)

    libraryImport.rootFolderId = 1
    libraryImport.resultsSeen = true
    expect(await cogUnread()).toBe(0)
  })

  it('counts the scan of another folder than the one shown, and reads it when that folder is shown', async () => {
    useJobsStore()

    scanJobs.jobs = [
      scan({ origin: other, status: 'running', rootFolderId: 2, rootFolderPath: '/srv/2' }),
    ]
    expect(useJobsStore().jobs).toHaveLength(1)
    expect(await cogUnread()).toBe(1)

    libraryImport.rootFolderId = 2
    expect(await cogUnread()).toBe(0)
  })

  it("counts a new scan once in the cog, though it makes the folder's earlier scan stale", async () => {
    useJobsStore()
    libraryImport.resultsSeen = false

    scanJobs.jobs = [
      scan({
        jobExternalId: 'new',
        origin: other,
        status: 'running',
        startedAt: '2026-12-14T11:00:00Z',
      }),
      scan({
        jobExternalId: 'old',
        origin: other,
        status: 'replaced',
        replacedBy: 'new',
        startedAt: '2026-12-14T10:00:00Z',
        foundAtOpen: true,
      }),
    ]

    // The older scan was found when the page opened and is replaced since: only the new one is news
    expect(await cogUnread()).toBe(1)
  })
})
