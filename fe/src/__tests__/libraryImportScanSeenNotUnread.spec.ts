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
import { getActivePinia } from 'pinia'
import { useJobsStore } from '@/stores/jobs'
import { JOBS_MENU_READ_STORAGE_KEY, toMenuSections } from '@/utils/jobDisplay'
import { useMenuReadState } from '@/composables/useMenuReadState'
import {
  completed,
  disposeStores,
  jobStarts,
  nextJobExternalIds,
  resetHarness,
  scanEnds,
  serverSays,
  getUnmatchedJobs,
  running,
} from './support/libraryImportScanHarness'
import {
  hideTab,
  listedJob,
  pageShowingFolder1,
  showTab,
} from './support/libraryImportNewerResultsHelpers'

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

// What the cog's badge counts in this tab
const cogUnread = () => {
  const items = toMenuSections(useJobsStore().notificationJobs).flatMap((section) => section.items)
  return useMenuReadState(JOBS_MENU_READ_STORAGE_KEY).unreadCount(items)
}

const FOLDER_2_PATH = '/srv/2'

// The browser tells the page when its tab is hidden
function tabGoesToBackground() {
  hideTab()
  document.dispatchEvent(new Event('visibilitychange'))
}

// A scan watched on the results area is not news in the cog: the user sees it there (the wheel, the
// reveal). A scan nobody sees, or of another folder than the one shown, is news as ever
describe('a scan of the folder shown on Library Import, in a visible tab, is not unread in the cog', () => {
  beforeEach(() => {
    resetHarness()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    showTab()
    disposeStores(getActivePinia())
  })

  it("counts none of this browser's own scan of the folder shown, queued, running or done", async () => {
    const store = await pageShowingFolder1()
    useJobsStore()
    nextJobExternalIds('own-seen-1')
    serverSays(running)

    await store.triggerScan(1)
    jobStarts('own-seen-1', 'Queued')
    await flushPromises()
    expect(cogUnread()).toBe(0)
    jobStarts('own-seen-1', 'Processing')
    await flushPromises()
    expect(cogUnread()).toBe(0)

    serverSays((id) => completed(id, '/srv/1/B.mp3'))
    getUnmatchedJobs.mockResolvedValue([listedJob({ jobExternalId: 'own-seen-1' })])
    scanEnds('own-seen-1')
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(useJobsStore().jobs[0]?.status).toBe('done')
    expect(cogUnread()).toBe(0)
  })

  it('counts none of the changes of a scan another browser ran on the folder shown', async () => {
    await pageShowingFolder1()
    useJobsStore()
    jobStarts('theirs-seen-1', 'Queued')
    jobStarts('theirs-seen-1', 'Processing')
    await flushPromises()
    expect(useJobsStore().jobs).toHaveLength(1)
    expect(cogUnread()).toBe(0)

    serverSays((id) => completed(id, '/srv/1/B.mp3'))
    getUnmatchedJobs.mockResolvedValue([listedJob({ jobExternalId: 'theirs-seen-1' })])
    scanEnds('theirs-seen-1')
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(useJobsStore().jobs[0]?.status).toBe('done')
    expect(cogUnread()).toBe(0)
  })

  it('counts the scan of a tab nobody sees, and reads it when the tab is seen again', async () => {
    await pageShowingFolder1()
    useJobsStore()
    tabGoesToBackground()
    jobStarts('theirs-hidden-1', 'Queued')
    jobStarts('theirs-hidden-1', 'Processing')
    await flushPromises()
    expect(cogUnread()).toBe(1)

    showTab()
    await flushPromises()
    expect(cogUnread()).toBe(0)
  })

  it('counts the scan while Library Import is not the page open, and reads it when it is again', async () => {
    const store = await pageShowingFolder1()
    useJobsStore()
    store.setPageShown(false)
    jobStarts('theirs-away-1', 'Queued')
    jobStarts('theirs-away-1', 'Processing')
    await flushPromises()
    expect(cogUnread()).toBe(1)

    store.setPageShown(true)
    await flushPromises()
    expect(cogUnread()).toBe(0)
  })

  it('counts the scan of another folder than the one shown, and reads it when that folder is shown', async () => {
    const store = await pageShowingFolder1()
    useJobsStore()
    jobStarts('theirs-folder2-1', 'Queued', { rootFolderPath: FOLDER_2_PATH })
    jobStarts('theirs-folder2-1', 'Processing', { rootFolderPath: FOLDER_2_PATH })
    await flushPromises()
    expect(useJobsStore().jobs).toHaveLength(1)
    expect(cogUnread()).toBe(1)

    await store.initFromRootFolder(2)
    await flushPromises()
    expect(cogUnread()).toBe(0)
  })
})
