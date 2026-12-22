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
import {
  channel,
  done,
  libraryImport,
  other,
  own,
  ownOtherTab,
  scan,
  scanJobs,
} from './support/jobsStoreMocks'

const mocks = vi.hoisted(() => () => import('./support/jobsStoreMocks'))
vi.mock('@/stores/scanJobs', async () => {
  const { scanJobs } = await mocks()
  return { useScanJobsStore: () => scanJobs }
})
vi.mock('@/services/jobEvents/jobEventIdentity', async () => {
  const { own } = await mocks()
  return { getBrowserId: () => own.browserId, getSessionId: () => own.sessionId }
})
vi.mock('@/services/jobEvents', async () => {
  const { channel } = await mocks()
  return { getInternalChannel: () => channel }
})
vi.mock('@/stores/rootFolders', async () => {
  const { rootFolders } = await mocks()
  return { useRootFoldersStore: () => rootFolders }
})
vi.mock('@/stores/libraryImport', async () => {
  const { libraryImport } = await mocks()
  return { useLibraryImportStore: () => libraryImport }
})

import {
  useJobsStore,
  ERASED_JOBS_STORAGE_KEY,
  HIDDEN_NOTIFICATIONS_STORAGE_KEY,
} from '@/stores/jobs'
import { useHiddenKeys } from '@/composables/useHiddenKeys'

describe('the job log, from the scans the server tells', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    sessionStorage.clear()
    // What the app keeps for the whole life of the tab starts empty in each test
    useHiddenKeys(ERASED_JOBS_STORAGE_KEY).keys.value = []
    useHiddenKeys(HIDDEN_NOTIFICATIONS_STORAGE_KEY).keys.value = []
    scanJobs.jobs = []
    scanJobs.cancel.mockClear()
    channel.send.mockClear()
    libraryImport.resultsSeen = false
    libraryImport.rootFolderId = null
  })

  describe('a scan that waits for the user', () => {
    const blockedBy = { rootFolderPath: '/srv/other', startedAt: '2026-08-08T10:30:00Z' }

    it('is an in-progress job "waiting for you" that leads to its folder, where the question is', () => {
      scanJobs.jobs = [scan({ status: 'queued', blockedBy })]

      const [job] = useJobsStore().jobs

      const folderPage = { name: 'library-import', query: { rootFolder: '7' } }
      expect(job).toMatchObject({
        status: 'waiting',
        active: true,
        cancelable: true,
        to: folderPage,
        action: { kind: 'follow', to: folderPage },
      })
      expect(job!.message).toContain('Waiting for you')
      expect(job!.message).toContain('/srv/other')
    })

    it('is a plain queued job once the user (or another of their tabs) answered', () => {
      scanJobs.jobs = [scan({ status: 'queued', blockedBy, acknowledgedBy: ownOtherTab })]

      expect(useJobsStore().jobs[0]!.status).toBe('queued')
    })

    it('is a plain queued job when the scan is queued behind nothing', () => {
      scanJobs.jobs = [scan({ status: 'queued', blockedBy: null })]

      expect(useJobsStore().jobs[0]!.status).toBe('queued')
    })

    it('is a plain queued job for a scan another browser started: it waits for nobody here', () => {
      scanJobs.jobs = [scan({ status: 'queued', blockedBy, origin: other })]

      expect(useJobsStore().jobs[0]!.status).toBe('queued')
    })
  })

  describe('a scan the server settled by itself', () => {
    it('says so in its details, with what it waited for', () => {
      scanJobs.jobs = [done({ settledAutomatically: true, waitedBehind: '/srv/other' })]

      const { message } = useJobsStore().jobs[0]!

      expect(message).toContain('Settled automatically: started after the other scan')
      expect(message).toContain('Waited behind the scan of /srv/other')
    })

    it('says nothing of it for a scan someone answered', () => {
      scanJobs.jobs = [done({ waitedBehind: '/srv/other' })]

      expect(useJobsStore().jobs[0]!.message).not.toContain('Settled automatically')
    })
  })

  describe('the scan', () => {
    it('is a running job that leads back to its folder, and can be canceled', () => {
      scanJobs.jobs = [scan()]

      expect(useJobsStore().jobs[0]).toMatchObject({
        id: 'library-import-scan-a',
        kind: 'library-import-scan',
        title: 'Scanning Audiobooks A for unmatched files',
        description: 'Scan root dir: /media/audiobooks',
        status: 'running',
        active: true,
        cancelable: true,
        stale: false,
        startedAt: '2026-08-08T10:40:00Z',
        finishedAt: undefined,
        message: expect.stringContaining('Library Import · started at 10:40'),
        to: { name: 'library-import', query: { rootFolder: '7' } },
        action: { kind: 'follow', label: 'Follow job progress' },
      })
    })

    it('offers its results once done, with how many books it found', () => {
      scanJobs.jobs = [done()]

      expect(useJobsStore().jobs[0]).toMatchObject({
        status: 'done',
        title: 'Scan of Audiobooks A finished',
        message: '2 unmatched books',
        active: false,
        cancelable: false,
        finishedAt: '2026-08-08T10:42:00Z',
        action: { kind: 'results', label: 'See job results' },
      })
    })

    it('says one unmatched book in the singular', () => {
      scanJobs.jobs = [done({ itemCount: 1 })]

      expect(useJobsStore().jobs[0]!.message).toBe('1 unmatched book')
    })

    it('says why a failed scan failed, and that a canceled one was', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'f', status: 'failed', error: 'Folder gone', rootFolderId: 9 }),
        scan({ jobExternalId: 'c', status: 'canceled', rootFolderId: 7 }),
      ]

      const [failed, canceled] = useJobsStore().jobs

      expect(failed).toMatchObject({
        status: 'failed',
        title: 'Scan of Audiobooks B failed',
        message: expect.stringContaining('Folder gone'),
        action: { disabledReason: 'This scan has no results: it failed' },
      })
      expect(canceled).toMatchObject({
        status: 'canceled',
        title: 'Scan of Audiobooks A canceled',
        action: { disabledReason: 'This scan has no results: it was canceled' },
      })
    })

    it('says a queued scan is queued, and cancelable', () => {
      scanJobs.jobs = [scan({ status: 'queued', origin: other })]

      expect(useJobsStore().jobs[0]).toMatchObject({
        status: 'queued',
        active: true,
        cancelable: true,
        action: { kind: 'follow' },
      })
    })

    // The cancel is on its way: running until the server says how it ended. Cancel stays shown
    // (hiding it moves the row's buttons), blocked with the reason
    it('shows a canceling scan as still active, with its Cancel blocked and saying why', () => {
      scanJobs.jobs = [scan({ canceling: true })]

      expect(useJobsStore().jobs[0]).toMatchObject({
        status: 'running',
        title: 'Canceling the scan of Audiobooks A',
        active: true,
        cancelable: true,
        cancelBlockedReason: 'The cancel is on its way to the server',
      })
    })

    it('blocks no Cancel of a scan that runs', () => {
      scanJobs.jobs = [scan()]

      expect(useJobsStore().jobs[0]!.cancelBlockedReason).toBeUndefined()
    })

    it('names a folder it does not know "root folder"', () => {
      scanJobs.jobs = [scan({ rootFolderId: 99, rootFolderPath: '/gone' })]

      expect(useJobsStore().jobs[0]!.title).toBe('Scanning root folder for unmatched files')
    })

    it('lists the scans newest first, as the model gives them', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'new', rootFolderId: 9 }),
        done({ jobExternalId: 'old' }),
      ]

      expect(useJobsStore().jobs.map((job) => job.id)).toEqual([
        'library-import-scan-new',
        'library-import-scan-old',
      ])
    })

    it('knows whether a job is running, for the spinning cog', () => {
      const store = useJobsStore()
      expect(store.hasActiveJobs).toBe(false)

      scanJobs.jobs = [done()]
      expect(store.hasActiveJobs).toBe(false)

      scanJobs.jobs = [scan()]
      expect(store.hasActiveJobs).toBe(true)
    })
  })

  describe('where a scan comes from', () => {
    it('says a scan of this browser is its own, whatever its tab', () => {
      scanJobs.jobs = [scan({ origin: ownOtherTab })]

      const [job] = useJobsStore().jobs

      expect(job).toMatchObject({ origin: 'here', startedElsewhere: false })
    })

    it('says it in the details of a joined scan, and of one only seen', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'j', origin: other, joinedBy: [ownOtherTab], rootFolderId: 9 }),
        scan({ jobExternalId: 's', origin: other }),
      ]

      const [joined, seen] = useJobsStore().jobs

      expect(joined).toMatchObject({ origin: 'joined', startedElsewhere: true })
      expect(joined!.message).toContain('Started by another browser; your Scan joined it')
      expect(seen).toMatchObject({ origin: 'elsewhere', startedElsewhere: true })
      expect(seen!.message).toContain('Started by another browser')
    })

    it('says a scan canceled from another browser, or from another tab, and says nothing of its own', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'b', status: 'canceled', lastChangeBy: other, rootFolderId: 9 }),
        scan({ jobExternalId: 't', status: 'canceled', lastChangeBy: ownOtherTab }),
        scan({ jobExternalId: 'o', status: 'canceled', lastChangeBy: own, rootFolderId: 8 }),
      ]

      const [fromBrowser, fromTab, ownCancel] = useJobsStore().jobs

      expect(fromBrowser!.message).toContain('canceled from another browser')
      expect(fromTab!.message).toContain('canceled from another tab')
      expect(ownCancel!.message).not.toContain('canceled from')
    })

    it('is not news for the cog while it is as the list showed it when the page opened', () => {
      scanJobs.jobs = [scan({ foundAtOpen: true, origin: other })]

      expect(useJobsStore().jobs[0]!.foundAtOpen).toBe(true)
    })
  })
})
