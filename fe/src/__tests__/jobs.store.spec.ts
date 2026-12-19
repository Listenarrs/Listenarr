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
import type { ScanJob } from '@/stores/libraryImportScanJobs'

const own = { browserId: 'browser-own', sessionId: 'tab-own' }
const ownOtherTab = { browserId: 'browser-own', sessionId: 'tab-other' }
const other = { browserId: 'browser-other', sessionId: 'tab-x' }

const scanJobs = reactive({ jobs: [] as ScanJob[], cancel: vi.fn(async () => undefined) })
vi.mock('@/stores/scanJobs', () => ({ useScanJobsStore: () => scanJobs }))
vi.mock('@/services/jobEvents/jobEventIdentity', () => ({
  getBrowserId: () => own.browserId,
  getSessionId: () => own.sessionId,
}))

const channel = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>()
  return {
    send: vi.fn(),
    onEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: vi.fn(),
    hear: (event: unknown) => listeners.forEach((listener) => listener(event)),
  }
})
vi.mock('@/services/jobEvents', () => ({ getInternalChannel: () => channel }))

const rootFolders = reactive({
  folders: [
    { id: 7, name: 'Audiobooks A', path: '/media/audiobooks' },
    { id: 9, name: 'Audiobooks B', path: '/media/b' },
  ],
})
vi.mock('@/stores/rootFolders', () => ({ useRootFoldersStore: () => rootFolders }))

const libraryImport = reactive({ resultsSeen: false, rootFolderId: null as number | null })
vi.mock('@/stores/libraryImport', () => ({ useLibraryImportStore: () => libraryImport }))

import {
  useJobsStore,
  ERASED_JOBS_STORAGE_KEY,
  HIDDEN_NOTIFICATIONS_STORAGE_KEY,
} from '@/stores/jobs'
import { useHiddenKeys } from '@/composables/useHiddenKeys'
import { JOBS_MENU_READ_STORAGE_KEY } from '@/utils/jobDisplay'

function scan(overrides: Partial<ScanJob> = {}): ScanJob {
  return {
    jobExternalId: 'a',
    rootFolderId: 7,
    rootFolderPath: '/media/audiobooks',
    status: 'running',
    startedAt: '2026-08-08T10:40:00Z',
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

const done = (overrides: Partial<ScanJob> = {}) =>
  scan({ status: 'done', itemCount: 2, finishedAt: '2026-08-08T10:42:00Z', ...overrides })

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
