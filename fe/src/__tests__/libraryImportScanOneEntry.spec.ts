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
import { toMenuSections } from '@/utils/jobDisplay'
import { useMenuReadState } from '@/composables/useMenuReadState'
import {
  completed,
  deferred,
  disposeStores,
  jobChanges,
  jobStarts,
  saveTask,
  savedScan,
  nextJobExternalIds,
  resetHarness,
  twoTabs,
  scanEnds,
  scanUnmatchedFiles,
  serverSays,
  getUnmatchedJobs,
  running,
} from './support/libraryImportScanHarness'
import { listedJob, pageShowingFolder1 } from './support/libraryImportNewerResultsHelpers'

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

// What the cog lists: one entry per job
const cogIds = () =>
  toMenuSections(useJobsStore().notificationJobs).flatMap((section) =>
    section.items.map((menuItem) => menuItem.id),
  )
const cogUnread = () => {
  const items = toMenuSections(useJobsStore().notificationJobs).flatMap((section) => section.items)
  return useMenuReadState('listenarr.jobs.read').unreadCount(items)
}

// These specs count what the cog holds, which a scan of the folder the user is watching never does
// (libraryImportScanSeenNotUnread.spec): the page is not the one open, so the scans count as news
async function pageShowingFolder1ButNotSeen() {
  const store = await pageShowingFolder1()
  store.setPageShown(false)
  return store
}

describe('one job, one entry: the cog, the Jobs page and the history', () => {
  beforeEach(() => {
    resetHarness()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => disposeStores(getActivePinia()))

  it('lists the browser that started a scan once, whatever order the start answer and the start events come in', async () => {
    const store = await pageShowingFolder1ButNotSeen()
    const jobs = useJobsStore()
    nextJobExternalIds('mine-1')
    const answer = deferred<{ jobExternalId: string; outcome: string }>()
    scanUnmatchedFiles.mockReturnValueOnce(answer.promise)
    serverSays(running)

    const started = store.triggerScan(1)
    await flushPromises()
    // The server's creation and worker events reach this browser before the start answer
    jobStarts('mine-1', 'Queued')
    jobStarts('mine-1', 'Processing')
    await flushPromises()
    expect(cogIds()).toEqual(['library-import-scan-mine-1'])

    answer.resolve({ jobExternalId: 'mine-1', outcome: 'started' })
    await started
    await flushPromises()
    expect(cogIds()).toEqual(['library-import-scan-mine-1'])
    expect(jobs.jobs).toHaveLength(1)
    expect(cogUnread()).toBe(1)
  })

  it('lists the browser that joins a scan once, and the end updates that entry', async () => {
    const store = await pageShowingFolder1ButNotSeen()
    const jobs = useJobsStore()
    // Another browser's scan, told by its start event
    jobStarts('theirs-1', 'Queued')
    jobStarts('theirs-1', 'Processing')
    await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
    expect(cogIds()).toEqual(['library-import-scan-theirs-1'])

    // This browser's Scan joins it
    nextJobExternalIds('mine-1')
    scanUnmatchedFiles.mockResolvedValueOnce({ jobExternalId: 'theirs-1', outcome: 'joined' })
    await store.triggerScan(1)
    await flushPromises()
    expect(cogIds()).toEqual(['library-import-scan-theirs-1'])
    expect(jobs.jobs).toHaveLength(1)
    expect(cogUnread()).toBe(1)

    // It ends
    serverSays((id) => completed(id, '/srv/1/B.mp3'))
    getUnmatchedJobs.mockResolvedValue([listedJob({ jobExternalId: 'theirs-1' })])
    scanEnds('theirs-1')
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(cogIds()).toEqual(['library-import-scan-theirs-1'])
    expect(jobs.jobs).toHaveLength(1)
    expect(jobs.jobs[0]?.status).toBe('done')
    expect(cogUnread()).toBe(1)
  })

  it('lists a joiner once when the start event of the joined scan comes after the join answer', async () => {
    const store = await pageShowingFolder1ButNotSeen()
    const jobs = useJobsStore()
    nextJobExternalIds('mine-1')
    scanUnmatchedFiles.mockResolvedValueOnce({ jobExternalId: 'theirs-1', outcome: 'joined' })
    await store.triggerScan(1)
    await flushPromises()
    jobStarts('theirs-1', 'Queued')
    jobStarts('theirs-1', 'Processing')
    await flushPromises()
    expect(cogIds()).toEqual(['library-import-scan-theirs-1'])
    expect(jobs.jobs).toHaveLength(1)
  })

  it('lists the scan once in each tab of the browser that started it', async () => {
    const { firstTab, secondTab } = await twoTabs()
    const rootFolders = (await import('@/stores/rootFolders')).useRootFoldersStore
    rootFolders().folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
    nextJobExternalIds('mine-1')
    const answer = deferred<{ jobExternalId: string; outcome: string }>()
    scanUnmatchedFiles.mockReturnValueOnce(answer.promise)
    const started = firstTab.triggerScan(1)
    await flushPromises()
    jobStarts('mine-1', 'Queued')
    jobStarts('mine-1', 'Processing')
    await flushPromises()
    answer.resolve({ jobExternalId: 'mine-1', outcome: 'started' })
    await started
    await flushPromises()
    for (const tab of [firstTab, secondTab])
      expect([tab.scanTask, ...tab.scanHistory].map((scan) => scan?.jobExternalId)).toEqual([
        'mine-1',
      ])
  })

  it('lists a fast scan once when its end event and the job list come before the start answer', async () => {
    const store = await pageShowingFolder1ButNotSeen()
    const jobs = useJobsStore()
    nextJobExternalIds('mine-1')
    const answer = deferred<{ jobExternalId: string; outcome: string }>()
    scanUnmatchedFiles.mockReturnValueOnce(answer.promise)
    serverSays((id) => completed(id, '/srv/1/B.mp3'))
    getUnmatchedJobs.mockResolvedValue([listedJob({ jobExternalId: 'mine-1' })])

    const started = store.triggerScan(1)
    await flushPromises()
    jobStarts('mine-1', 'Queued')
    jobStarts('mine-1', 'Processing')
    scanEnds('mine-1')
    await flushPromises()
    answer.resolve({ jobExternalId: 'mine-1', outcome: 'started' })
    await started
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()
    expect(cogIds()).toEqual(['library-import-scan-mine-1'])
    expect(jobs.jobs).toHaveLength(1)
    expect(cogUnread()).toBe(1)
  })

  it("counts a new scan once in the cog, though it makes the folder's earlier scan stale", async () => {
    saveTask(
      savedScan({
        jobExternalId: 'old-1',
        status: 'done',
        startedAt: '2026-10-21T08:59:00Z',
        finishedAt: '2026-10-21T09:00:00Z',
        itemCount: 0,
      }),
    )
    const store = await pageShowingFolder1ButNotSeen()
    const jobs = useJobsStore()
    // The user has seen the earlier scan in the cog
    const seen = toMenuSections(jobs.notificationJobs).flatMap((section) => section.items)
    useMenuReadState('listenarr.jobs.read').markRead(seen)
    expect(cogUnread()).toBe(0)
    nextJobExternalIds('mine-1')
    serverSays((id) =>
      id === 'old-1'
        ? { jobExternalId: id, status: 'Replaced', replacedBy: 'mine-1', items: [] }
        : completed(id),
    )

    await store.triggerScan(1)
    jobChanges('old-1', 'Replaced', 'mine-1')
    jobStarts('mine-1', 'Queued')
    jobStarts('mine-1', 'Processing')
    await vi.advanceTimersByTimeAsync(5_000)
    await flushPromises()

    // The new scan is the news; the earlier one only moved to Stale
    expect(cogIds()).toEqual(['library-import-scan-mine-1', 'library-import-scan-old-1'])
    expect(jobs.jobs.find((job) => job.id === 'library-import-scan-old-1')?.stale).toBe(true)
    expect(cogUnread()).toBe(1)
  })
})
