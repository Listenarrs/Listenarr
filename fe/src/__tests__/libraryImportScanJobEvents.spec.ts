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
import {
  disposeStores,
  getSavedUnmatchedFiles,
  jobChanges,
  resetHarness,
  saveHistory,
  savedScan,
  server,
} from './support/libraryImportScanHarness'
import {
  NEWER_AT,
  pageShowingFolder1,
  paths,
  revealOff,
  revealOn,
  savedResults,
  SHOWN_AT,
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

// A scan that ended done, of folder 1 unless said
const doneScan = (jobExternalId: string, extra: object = {}) =>
  savedScan({ jobExternalId, status: 'done', finishedAt: SHOWN_AT, itemCount: 1, ...extra })

describe('a done Library Import scan the server says changed', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  async function storeWith(...scans: object[]) {
    saveHistory(scans)
    const store = await pageShowingFolder1()
    server.queries.length = 0
    return store
  }

  it('turns replaced, with the scan that replaced it, without asking the server', async () => {
    const store = await storeWith(doneScan('job-a'))

    jobChanges('job-a', 'Replaced', 'job-newer')

    expect(store.scanTask).toMatchObject({ status: 'replaced', replacedBy: 'job-newer' })
    expect(server.queries.map((query) => query.query)).not.toContain('status')
  })

  it('turns expired', async () => {
    const store = await storeWith(doneScan('job-a'))

    jobChanges('job-a', 'Expired')

    expect(store.scanTask?.status).toBe('expired')
  })

  it('does the same to a done scan another browser ran', async () => {
    const store = await storeWith(doneScan('job-a', { startedElsewhere: true }))

    jobChanges('job-a', 'Replaced', 'job-newer')

    expect(store.scanHistory[0]?.status).toBe('replaced')
  })

  describe('and the results area of the folder shown', () => {
    beforeEach(() => {
      revealOn()
      useToast().toasts.splice(0)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })
    afterEach(revealOff)

    it('clears the rows, shows the panel and says so when the scan behind them expired', async () => {
      const store = await storeWith(doneScan('job-a'))
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })

      jobChanges('job-a', 'Expired')

      await vi.waitFor(() => expect(paths(store)).toEqual([]))
      expect(store.resultsGoneFolderId).toBe(1)
      expect(store.resultsReveal.revealText).toBe(
        'Results no longer available: the server no longer has them',
      )
      expect(store.resultsReveal.revealTone).toBe('warning')
      expect(toastMessages()).toEqual([])
    })

    it('shows the newer results when the scan behind the rows was replaced', async () => {
      const store = await storeWith(doneScan('job-a'))
      savedResults('/srv/1/B.mp3', NEWER_AT)

      jobChanges('job-a', 'Replaced', 'job-newer')

      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(store.resultsReveal.revealText).toBe(
        'Newer scan results from another browser: 1 unmatched file',
      )
      expect(toastMessages()).toEqual([])
    })
  })

  it('leaves the folder shown alone when the scan was of another folder', async () => {
    const store = await storeWith(doneScan('job-a', { rootFolderId: 2 }))
    getSavedUnmatchedFiles.mockClear()

    jobChanges('job-a', 'Replaced', 'job-newer')

    expect(store.scanTask?.status).toBe('replaced')
    expect(getSavedUnmatchedFiles).not.toHaveBeenCalled()
  })

  it('ignores an event about a scan the page does not have and cannot learn', async () => {
    const store = await storeWith()

    jobChanges('unknown', 'Expired')
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(store.scanTask).toBeNull()
    expect(store.scanHistory).toHaveLength(0)
  })
})
