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
import { channel, done, libraryImport, other, own, scan, scanJobs } from './support/jobsStoreMocks'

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
import { JOBS_MENU_READ_STORAGE_KEY } from '@/utils/jobDisplay'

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

  describe('stale scans', () => {
    const folderPage = { name: 'library-import', query: { rootFolder: '7' } }

    it.each([
      ['replaced by a scan of this browser', 'replaced', 'a-new', false],
      ['replaced by a scan of another browser', 'replaced', 'b-new', true],
    ] as const)('says a scan %s is stale, and why', (_name, status, replacer, fromElsewhere) => {
      scanJobs.jobs = [
        scan({
          jobExternalId: replacer,
          origin: fromElsewhere ? other : own,
          status: 'done',
          rootFolderId: 9,
        }),
        scan({
          jobExternalId: 'old',
          status,
          replacedBy: replacer,
          finishedAt: '2026-08-08T10:41:00Z',
        }),
      ]

      const older = useJobsStore().jobs[1]!

      expect(older).toMatchObject({ stale: true, to: undefined })
      expect(older.action!.disabledReason).toBe(
        fromElsewhere
          ? 'Stale result: this scan was replaced by a more recent scan of the same folder, from another browser'
          : 'Stale result: this scan was replaced by a more recent scan of the same folder',
      )
    })

    it.each([
      ['canceled', 'Scan of Audiobooks A canceled', undefined],
      ['failed', 'Scan of Audiobooks A failed', undefined],
      ['done', 'Scan of Audiobooks A finished', '3 unmatched books'],
    ] as const)(
      'a replaced scan that %s says so, with the time it ended',
      (endedAs, title, message) => {
        scanJobs.jobs = [
          scan({
            status: 'replaced',
            endedAs,
            replacedBy: 'newer',
            itemCount: endedAs === 'done' ? 3 : null,
            errorReason: endedAs === 'failed' ? 'folder-unavailable' : null,
            finishedAt: '2026-08-08T10:41:00Z',
            lastChangeBy: other,
          }),
        ]

        const [job] = useJobsStore().jobs

        expect(job).toMatchObject({
          stale: true,
          status: endedAs,
          title,
          finishedAt: '2026-08-08T10:41:00Z',
        })
        expect(job!.message).toContain(message ?? '')
        expect(job!.message.includes('canceled from another browser')).toBe(endedAs === 'canceled')
      },
    )

    it('is stale, with its results lost, once the server expired it', () => {
      scanJobs.jobs = [scan({ status: 'expired' })]

      expect(useJobsStore().jobs[0]).toMatchObject({
        stale: true,
        resultsLost: true,
        action: {
          disabledReason:
            'Stale result: the server no longer has the results of this scan (it restarted, or they expired)',
        },
      })
    })

    it('supersedes an older failed or canceled scan with a newer scan of its folder', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'new' }),
        scan({ jobExternalId: 'failed', status: 'failed', startedAt: '2026-08-08T10:00:00Z' }),
      ]

      expect(useJobsStore().jobs.map((job) => job.stale)).toEqual([false, true])
    })

    it('keeps an older done scan current, whatever the newer scan of its folder does', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'new', status: 'failed' }),
        done({ jobExternalId: 'old', startedAt: '2026-08-08T10:00:00Z' }),
      ]

      expect(useJobsStore().jobs[1]).toMatchObject({ stale: false, to: folderPage })
    })

    it('keeps a scan whose cancel is not answered out of what can be cleared, saying why', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'new' }),
        scan({
          jobExternalId: 'canceling',
          status: 'canceled',
          canceling: true,
          startedAt: '2026-08-08T10:00:00Z',
        }),
      ]
      const store = useJobsStore()

      expect(store.jobs[1]!.stale).toBe(true)
      expect(store.jobs[1]!.clearBlockedReason).toContain('not answered yet')
      expect(store.staleJobIds).toEqual([])
    })
  })

  describe('the Jobs page: Dismiss and Clear stale hide, and tell the other tabs', () => {
    const staleScans = () => [
      scan({ jobExternalId: 'live', rootFolderId: 9 }),
      scan({ jobExternalId: 'old-1', status: 'expired', startedAt: '2026-08-08T10:00:00Z' }),
      scan({
        jobExternalId: 'old-2',
        status: 'expired',
        startedAt: '2026-08-08T09:00:00Z',
        rootFolderId: 9,
      }),
    ]

    it('clears the stale jobs only, and leaves the others', () => {
      scanJobs.jobs = staleScans()
      const store = useJobsStore()

      store.clearStaleJobs()

      expect(store.jobs.map((job) => job.id)).toEqual(['library-import-scan-live'])
      expect(channel.send).toHaveBeenCalledExactlyOnceWith({
        kind: 'NotificationsDismissed',
        menu: 'listenarr.jobs.erased',
        keys: ['old-1', 'old-2'],
      })
    })

    it('dismisses one stale job, and never one that is not stale', () => {
      scanJobs.jobs = staleScans()
      const store = useJobsStore()

      store.dismiss('library-import-scan-live')
      expect(store.jobs).toHaveLength(3)

      store.dismiss('library-import-scan-old-1')
      expect(store.jobs.map((job) => job.id)).toEqual([
        'library-import-scan-live',
        'library-import-scan-old-2',
      ])
    })

    it('hides what another tab erased', () => {
      scanJobs.jobs = staleScans()
      const store = useJobsStore()

      channel.hear({
        kind: 'NotificationsDismissed',
        menu: 'listenarr.jobs.erased',
        keys: ['old-2'],
      })

      expect(store.jobs.map((job) => job.id)).toEqual([
        'library-import-scan-live',
        'library-import-scan-old-1',
      ])
    })

    it('forgets what it erased of a scan the tab no longer knows, so the list does not grow for good', () => {
      useHiddenKeys(ERASED_JOBS_STORAGE_KEY).hide(['gone-scan'])
      scanJobs.jobs = staleScans()

      useJobsStore().dismiss('library-import-scan-old-1')

      expect(JSON.parse(sessionStorage.getItem('listenarr.jobs.erased')!)).toEqual(['old-1'])
    })

    it('remembers what was erased after a reload of the tab', () => {
      scanJobs.jobs = staleScans()
      useJobsStore().dismiss('library-import-scan-old-1')

      expect(JSON.parse(sessionStorage.getItem('listenarr.jobs.erased')!)).toEqual(['old-1'])
    })

    it('cancels a cancelable scan through its store, and leaves an ended one alone', async () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'run' }),
        done({ jobExternalId: 'ended', rootFolderId: 9 }),
      ]
      const store = useJobsStore()

      await store.cancel('library-import-scan-run')
      await store.cancel('library-import-scan-ended')

      expect(scanJobs.cancel).toHaveBeenCalledExactlyOnceWith('run')
    })
  })

  describe('the notifications of the cog, apart from the job log', () => {
    const RUNNING = 'library-import-scan-running'
    const ENDED = 'library-import-scan-ended'
    const endedAndRunning = () => [
      scan({ jobExternalId: 'running' }),
      done({ jobExternalId: 'ended', rootFolderId: 9 }),
    ]

    it('lists every job of the log until it is dismissed from the notifications', () => {
      scanJobs.jobs = endedAndRunning()
      const store = useJobsStore()
      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING, ENDED])

      store.dismissNotification(ENDED)

      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING])
      expect(store.jobs.map((job) => job.id)).toEqual([RUNNING, ENDED])
      expect(channel.send).toHaveBeenCalledWith({
        kind: 'NotificationsDismissed',
        menu: 'listenarr.jobs.notifications.hidden',
        keys: [`${ENDED}:done`],
      })
    })

    it('forgets what it hid of a job no longer in the log', () => {
      useHiddenKeys(HIDDEN_NOTIFICATIONS_STORAGE_KEY).hide(['gone-job:done'])
      scanJobs.jobs = endedAndRunning()

      useJobsStore().dismissNotification(ENDED)

      expect(JSON.parse(sessionStorage.getItem(HIDDEN_NOTIFICATIONS_STORAGE_KEY)!)).toEqual([
        `${ENDED}:done`,
      ])
    })

    it('hides a running job, which goes on, until it ends', () => {
      scanJobs.jobs = endedAndRunning()
      const store = useJobsStore()

      store.dismissNotification(RUNNING)
      expect(store.notificationJobs.map((job) => job.id)).toEqual([ENDED])
      expect(store.jobs.find((job) => job.id === RUNNING)?.active).toBe(true)

      scanJobs.jobs = [done({ jobExternalId: 'running' }), scanJobs.jobs[1]!]
      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING, ENDED])
    })

    it('clears the notifications only: nothing is erased from the log', () => {
      scanJobs.jobs = endedAndRunning()
      const store = useJobsStore()

      store.clearNotifications()

      expect(store.notificationJobs).toEqual([])
      expect(store.jobs).toHaveLength(2)
    })

    it('hides what another tab dismissed, and remembers it after a reload', () => {
      scanJobs.jobs = endedAndRunning()
      const store = useJobsStore()

      channel.hear({
        kind: 'NotificationsDismissed',
        menu: 'listenarr.jobs.notifications.hidden',
        keys: [`${ENDED}:done`],
      })

      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING])
      expect(JSON.parse(sessionStorage.getItem('listenarr.jobs.notifications.hidden')!)).toEqual([
        `${ENDED}:done`,
      ])
    })
  })

  describe('what the user sees on Library Import is read as it changes', () => {
    it('marks the jobs of the folder shown read while the user looks at it', () => {
      scanJobs.jobs = [
        scan({ jobExternalId: 'shown' }),
        scan({ jobExternalId: 'other', rootFolderId: 9 }),
      ]
      libraryImport.rootFolderId = 7
      libraryImport.resultsSeen = true
      useJobsStore()

      const read = JSON.parse(
        sessionStorage.getItem(JOBS_MENU_READ_STORAGE_KEY) ?? '[]',
      ) as string[]

      expect(read.map((key) => key.split('\n')[0])).toEqual(['library-import-scan-shown'])
    })

    it('marks nothing read while nobody looks', () => {
      scanJobs.jobs = [scan()]
      libraryImport.rootFolderId = 7
      useJobsStore()

      expect(sessionStorage.getItem(JOBS_MENU_READ_STORAGE_KEY)).toBeNull()
    })
  })
})
