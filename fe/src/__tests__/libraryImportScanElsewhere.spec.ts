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
import { useHiddenKeys } from '@/composables/useHiddenKeys'
import { ERASED_JOBS_STORAGE_KEY } from '@/utils/jobDisplay'
import {
  cancelUnmatchedScan,
  disposeStores,
  getUnmatchedJobs,
  otherBrowser,
  resetHarness,
  scanEvent,
  sentCommands,
  serverPushes,
} from './support/libraryImportScanHarness'
import {
  jobStartsOf,
  listedJob,
  pageShowingFolder1,
  pushListedJob,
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

describe('the scans the server tells of other browsers', () => {
  beforeEach(() => {
    resetHarness()
    useHiddenKeys(ERASED_JOBS_STORAGE_KEY).keys.value = []
  })
  afterEach(() => disposeStores(getActivePinia()))

  describe('listed in the history', () => {
    it('lists the finished job a fresh browser finds, with its folder and its results count', async () => {
      getUnmatchedJobs.mockResolvedValue([listedJob()])

      const store = await pageShowingFolder1()

      expect(store.scanHistory).toHaveLength(1)
      expect(store.scanHistory[0]).toMatchObject({
        jobExternalId: 'elsewhere-1',
        rootFolderId: 1,
        folderName: 'Folder 1',
        status: 'done',
        itemCount: 1,
        startedElsewhere: true,
      })
      // Another browser's scan is never the page's current one
      expect(store.scanTask).toBeNull()
    })

    it.each([
      ['Queued', 'queued'],
      ['Processing', 'running'],
      ['Completed', 'done'],
      ['Failed', 'failed'],
      ['Canceled', 'canceled'],
    ])('lists a %s job as %s', async (status, shown) => {
      getUnmatchedJobs.mockResolvedValue([listedJob({ status })])

      const store = await pageShowingFolder1()

      expect(store.scanHistory[0]?.status).toBe(shown)
    })

    it('notes what the page found when it opened, and whether it was active then', async () => {
      getUnmatchedJobs.mockResolvedValue([
        listedJob({ jobExternalId: 'active', status: 'Processing', completedAt: null }),
        listedJob({ jobExternalId: 'over', enqueuedAt: '2026-10-21T10:00:00Z' }),
      ])

      const store = await pageShowingFolder1()

      const found = (id: string) => store.scanHistory.find((scan) => scan.jobExternalId === id)
      expect(found('active')?.foundAtOpenActive).toBe(true)
      expect(found('over')?.foundAtOpenActive).toBe(false)
    })

    it('notes nothing for a job an event tells after the page opened, which is news', async () => {
      const store = await pageShowingFolder1()

      jobStartsOf('elsewhere-1')

      expect(store.scanHistory[0]?.foundAtOpenActive).toBeUndefined()
    })

    it('keeps the order of the server: newest first', async () => {
      getUnmatchedJobs.mockResolvedValue([
        listedJob({ jobExternalId: 'old', enqueuedAt: '2026-10-21T09:00:00Z' }),
        listedJob({ jobExternalId: 'new', enqueuedAt: '2026-10-21T11:00:00Z' }),
      ])

      const store = await pageShowingFolder1()

      expect(store.scanHistory.map((scan) => scan.jobExternalId)).toEqual(['new', 'old'])
    })

    it('ignores a job of a folder the page does not have', async () => {
      const store = await pageShowingFolder1()

      pushListedJob(listedJob({ rootFolderPath: '/srv/gone' }))

      expect(store.scanHistory).toHaveLength(0)
    })

    it('does not list a job twice when the list and an event both bring it', async () => {
      getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing', completedAt: null })])
      const store = await pageShowingFolder1()

      jobStartsOf('elsewhere-1')

      expect(store.scanHistory).toHaveLength(1)
    })

    it('does not bring back a scan the user erased', async () => {
      useHiddenKeys(ERASED_JOBS_STORAGE_KEY).hide(['elsewhere-1'])
      getUnmatchedJobs.mockResolvedValue([listedJob()])

      const store = await pageShowingFolder1()

      expect(store.scanHistory).toHaveLength(0)
    })
  })

  describe('a running job of another browser', () => {
    it('has its folder show as scanning while it runs, and not block this browser from scanning', async () => {
      const store = await pageShowingFolder1()

      jobStartsOf('elsewhere-1')

      expect(store.scanStatus).toBe('scanning')
      expect(store.elsewhereScanning).toBe(true)
      expect(store.scanTaskActive).toBe(false)
    })

    it('shows how it ended when it failed or was canceled', async () => {
      const store = await pageShowingFolder1()
      jobStartsOf('elsewhere-1')

      serverPushes(scanEvent('elsewhere-1', { status: 'Canceled' }, { origin: otherBrowser }))

      expect(store.scanHistory[0]?.status).toBe('canceled')
      expect(store.scanStatus).toBe('done')
    })

    it('is canceled here when the user confirms, and the server says so', async () => {
      const store = await pageShowingFolder1()
      jobStartsOf('elsewhere-1')

      // The server's answer says whose scan it is, as every answer about a scan does
      cancelUnmatchedScan.mockResolvedValue({ status: 'Canceled', origin: otherBrowser })

      await store.cancelScan('elsewhere-1')

      expect(sentCommands('cancel')).toEqual([{ jobExternalId: 'elsewhere-1' }])
      expect(store.scanHistory[0]?.status).toBe('canceled')
    })

    it('turns replaced when the server says a newer scan replaced it', async () => {
      const store = await pageShowingFolder1()
      pushListedJob(listedJob())

      serverPushes(
        scanEvent('elsewhere-1', { status: 'Replaced', replacedBy: 'newer' }, { origin: null }),
      )

      expect(store.scanHistory[0]).toMatchObject({ status: 'replaced', replacedBy: 'newer' })
    })
  })
})
