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
import { useScanNotificationsStore } from '@/stores/scanNotifications'
import { useLibraryDeleteOperationsStore } from '@/stores/libraryDeleteOperations'

type ScanTask = {
  jobExternalId: string
  rootFolderId: number
  folderName: string | null
  folderPath?: string | null
  status:
    | 'starting'
    | 'queued'
    | 'running'
    | 'canceling'
    | 'done'
    | 'failed'
    | 'canceled'
    | 'replaced'
    | 'expired'
    | 'invalid'
  startedAt: string
  finishedAt: string | null
  error: string | null
  itemCount: number | null
  waitingForUser?: {
    reason: 'queued'
    blockedBy: { rootFolderPath: string; startedAt: string }
  }
  resolvedAutomatically?: 'started-after-wait'
  startedElsewhere?: boolean
  joined?: boolean
  errorReason?: string | null
  replacedBy?: string
  waitedBehind?: string
  foundAtOpenActive?: boolean
}

const libraryImport = reactive({
  scanTask: null as ScanTask | null,
  scanHistory: [] as ScanTask[],
  dismissScan: vi.fn(),
  deleteScans: vi.fn(),
  cancelScan: vi.fn(async () => undefined),
  checkScanResults: vi.fn(),
})

const moveJobs = reactive({
  trackedJobs: [] as Array<{
    jobId: string
    audiobookId?: number
    status: string
    progress: number
    phase?: string
    target?: string
  }>,
})

const library = reactive({ audiobooks: [] as Array<{ id: number; title: string }> })

vi.mock('@/stores/libraryImport', () => ({ useLibraryImportStore: () => libraryImport }))
vi.mock('@/stores/moveJobs', () => ({ useMoveJobsStore: () => moveJobs }))
vi.mock('@/stores/library', () => ({ useLibraryStore: () => library }))

import { useJobsStore } from '@/stores/jobs'

function scanTask(overrides: Partial<ScanTask> = {}): ScanTask {
  return {
    jobExternalId: 'a',
    rootFolderId: 7,
    folderName: 'Audiobooks A',
    status: 'running',
    startedAt: '2026-08-08T10:40:00Z',
    finishedAt: null,
    error: null,
    itemCount: null,
    ...overrides,
  }
}

describe('jobs store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    libraryImport.scanTask = null
    libraryImport.scanHistory = []
    libraryImport.dismissScan.mockReset()
    libraryImport.deleteScans.mockReset()
    libraryImport.cancelScan.mockReset()
    moveJobs.trackedJobs = []
    library.audiobooks = [{ id: 42, title: 'Dune' }]
  })

  describe('the Library Import scan that waits for the user', () => {
    const waiting = {
      reason: 'queued' as const,
      blockedBy: { rootFolderPath: '/srv/other', startedAt: '2026-08-08T10:30:00Z' },
    }

    it('is an in-progress job "waiting for you" that leads to its folder, where the question is', () => {
      libraryImport.scanTask = scanTask({ status: 'running', waitingForUser: waiting })

      const [job] = useJobsStore().jobs

      const folderPage = { name: 'library-import', query: { rootFolder: '7' } }
      expect(job).toMatchObject({
        status: 'waiting',
        active: true,
        cancelable: true,
        to: folderPage,
        action: { kind: 'follow', to: folderPage },
      })
      expect(job.message).toContain('Waiting for you')
      expect(job.message).toContain('/srv/other')
    })

    it('is a plain running job once the user decided', () => {
      libraryImport.scanTask = scanTask({ status: 'running' })

      expect(useJobsStore().jobs[0].status).toBe('running')
    })
  })

  describe('a Library Import scan the page settled by itself', () => {
    it('says so in its details', () => {
      libraryImport.scanTask = scanTask({
        status: 'done',
        finishedAt: '2026-08-08T10:42:00Z',
        itemCount: 2,
        resolvedAutomatically: 'started-after-wait',
      })

      expect(useJobsStore().jobs[0].message).toContain(
        'Settled automatically: started after the other scan',
      )
    })

    it('says nothing of it for a scan the user decided', () => {
      libraryImport.scanTask = scanTask({ status: 'done', itemCount: 2 })

      expect(useJobsStore().jobs[0].message).not.toContain('Settled automatically')
    })
  })

  describe('the Library Import scan', () => {
    it('is a running job that leads back to its folder, and can be canceled', () => {
      libraryImport.scanTask = scanTask({ status: 'starting' })

      const [job] = useJobsStore().jobs

      expect(job).toMatchObject({
        id: 'library-import-scan-a',
        kind: 'library-import-scan',
        title: 'Scanning Audiobooks A for unmatched files',
        status: 'running',
        active: true,
        cancelable: true,
        stale: false,
        startedAt: '2026-08-08T10:40:00Z',
        finishedAt: undefined,
        to: { name: 'library-import', query: { rootFolder: '7' } },
        action: {
          kind: 'follow',
          label: 'Follow job progress',
          to: { name: 'library-import', query: { rootFolder: '7' } },
          disabledReason: undefined,
        },
      })
    })

    it('offers its results once done, with when it finished', () => {
      libraryImport.scanTask = scanTask({
        status: 'done',
        itemCount: 3,
        finishedAt: '2026-08-08T10:42:00Z',
      })

      expect(useJobsStore().jobs[0]).toMatchObject({
        finishedAt: '2026-08-08T10:42:00Z',
        action: {
          kind: 'results',
          label: 'See job results',
          to: { name: 'library-import', query: { rootFolder: '7' } },
          disabledReason: undefined,
        },
      })
    })

    it.each([
      ['failed', 'This scan has no results: it failed'],
      ['canceled', 'This scan has no results: it was canceled'],
    ] as const)('has no results to show when it %s', (status, reason) => {
      libraryImport.scanTask = scanTask({ status })

      expect(useJobsStore().jobs[0]?.action).toMatchObject({
        kind: 'results',
        label: 'See job results',
        to: undefined,
        disabledReason: reason,
      })
    })

    it('lists every scan of the session, newest first', () => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'c', rootFolderId: 9, folderName: 'C' })
      libraryImport.scanHistory = [
        scanTask({ jobExternalId: 'b', status: 'done', itemCount: 2 }),
        scanTask({ jobExternalId: 'a', status: 'canceled' }),
      ]

      expect(useJobsStore().jobs.map((job) => job.id)).toEqual([
        'library-import-scan-c',
        'library-import-scan-b',
        'library-import-scan-a',
      ])
    })

    // The server says its results are gone: stale, whatever else the folder has
    it.each([
      [
        'replaced',
        'Stale result: this scan was replaced by a more recent scan of the same folder',
        false,
      ],
      [
        'expired',
        'Stale result: the server no longer has the results of this scan (it restarted, or they expired)',
        true,
      ],
      [
        'invalid',
        'Stale result: the server no longer has the results of this scan (it restarted, or they expired)',
        true,
      ],
    ] as const)('takes a %s scan for stale, with no way to its results', (status, reason, lost) => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'old', status, itemCount: 2 })

      expect(useJobsStore().libraryImportJobs[0]).toMatchObject({
        status: 'done',
        stale: true,
        resultsLost: lost,
        to: undefined,
        active: false,
        action: {
          kind: 'results',
          label: 'See job results',
          to: undefined,
          disabledReason: reason,
        },
      })
    })

    it('clears the stale jobs only', () => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'new', status: 'done', itemCount: 1 })
      libraryImport.scanHistory = [
        scanTask({ jobExternalId: 'old', status: 'replaced', itemCount: 2 }),
        scanTask({ jobExternalId: 'other', rootFolderId: 9, status: 'done', itemCount: 0 }),
      ]
      libraryImport.deleteScans.mockReset()
      const store = useJobsStore()

      store.clearStaleJobs()

      expect(libraryImport.deleteScans).toHaveBeenCalledWith(['old'])
    })

    // Erased, its cancel would never be sent again: it stays until the server answers it
    it('keeps a scan whose cancel is not answered out of what can be cleared, saying why', () => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'new', status: 'done', itemCount: 1 })
      libraryImport.scanHistory = [
        scanTask({ jobExternalId: 'old', status: 'replaced', itemCount: 2 }),
        scanTask({ jobExternalId: 'unsent', status: 'canceling' }),
      ]
      libraryImport.deleteScans.mockReset()
      const store = useJobsStore()

      expect(store.staleJobIds).toEqual(['library-import-scan-old'])
      expect(
        store.jobs.find((job) => job.id === 'library-import-scan-unsent')?.clearBlockedReason,
      ).toBe('Its cancel is not answered yet: it can be cleared once the server answers it')
      store.clearStaleJobs()
      expect(libraryImport.deleteScans).toHaveBeenCalledWith(['old'])
      store.dismiss('library-import-scan-unsent')
      expect(libraryImport.dismissScan).not.toHaveBeenCalled()
    })

    it('says when a scan was started from another browser', () => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'joined', joined: true })
      libraryImport.scanHistory = [scanTask({ jobExternalId: 'own', status: 'done', itemCount: 1 })]

      const store = useJobsStore()

      expect(store.libraryImportJobs.map((job) => [job.id, job.startedElsewhere])).toEqual([
        ['library-import-scan-joined', true],
        ['library-import-scan-own', false],
      ])
    })

    it('says a job the server listed for another browser was started elsewhere', () => {
      libraryImport.scanHistory = [
        scanTask({ jobExternalId: 'listed', startedElsewhere: true, status: 'running' }),
      ]

      const [listedJob] = useJobsStore().libraryImportJobs

      expect(listedJob).toMatchObject({ startedElsewhere: true, cancelable: true, active: true })
    })

    // The cog counts it when it changes, not for what the page found when it opened
    it.each([
      ['is still as it was found', 'running', true, true],
      ['ended since', 'done', true, false],
      ['was found ended', 'done', false, true],
      ['was not found at the page opening', 'running', undefined, false],
    ])('a job another browser started %s: found at open %s', (_, status, found, expected) => {
      libraryImport.scanHistory = [
        scanTask({
          jobExternalId: 'listed',
          startedElsewhere: true,
          status: status as ScanTask['status'],
          foundAtOpenActive: found,
        }),
      ]

      expect(useJobsStore().libraryImportJobs[0]?.foundAtOpen).toBe(expected)
    })

    describe('where a scan comes from', () => {
      const originOf = (task: ScanTask) => {
        libraryImport.scanTask = null
        libraryImport.scanHistory = [task]
        return useJobsStore().libraryImportJobs[0]!
      }

      it.each([
        ['started by this browser', {}, 'here'],
        [
          'joined: this browser clicked Scan on a scan another browser started',
          { joined: true },
          'joined',
        ],
        ['only seen: never clicked here', { startedElsewhere: true }, 'elsewhere'],
      ])('is %s', (_, fields, origin) => {
        expect(originOf(scanTask(fields)).origin).toBe(origin)
      })

      it('says it in the details of a joined scan, and of one only seen', () => {
        expect(originOf(scanTask({ joined: true })).message).toContain(
          'Started by another browser; your Scan joined it',
        )
        expect(originOf(scanTask({ startedElsewhere: true })).message).toContain(
          'Started by another browser',
        )
        expect(originOf(scanTask({ startedElsewhere: true })).message).not.toContain('joined')
        expect(originOf(scanTask()).message).not.toContain('another browser')
      })

      it('says a scan that waited for another job, once it started, and what it waited for', () => {
        const waited = originOf(scanTask({ waitedBehind: '/srv/other' }))

        expect(waited.message).toContain('Waited behind the scan of /srv/other')
        expect(originOf(scanTask()).message).not.toContain('Waited behind')
      })

      it('keeps the settled sentence of a scan nobody answered, next to what it waited for', () => {
        const settled = originOf(
          scanTask({ waitedBehind: '/srv/other', resolvedAutomatically: 'started-after-wait' }),
        )

        expect(settled.message).toContain('Waited behind the scan of /srv/other')
        expect(settled.message).toContain('Settled automatically')
      })

      it('says a scan canceled from another browser, and a replacement from another browser', () => {
        const canceledElsewhere = originOf(
          scanTask({ status: 'canceled', errorReason: 'canceled-elsewhere' }),
        )
        expect(canceledElsewhere.message).toContain('canceled from another browser')
        expect(
          originOf(scanTask({ status: 'canceled', errorReason: 'canceled-here' })).message,
        ).not.toContain('another browser')

        libraryImport.scanHistory = [
          scanTask({ jobExternalId: 'old', status: 'replaced', replacedBy: 'newer' }),
          scanTask({
            jobExternalId: 'newer',
            startedElsewhere: true,
            startedAt: '2026-08-08T10:50:00Z',
          }),
        ]
        const old = useJobsStore().libraryImportJobs.find((job) => job.id.endsWith('old'))!
        expect(old.action?.disabledReason).toContain('from another browser')
      })

      it('does not say from another browser when the replacing scan is not known here', () => {
        libraryImport.scanHistory = [
          scanTask({ jobExternalId: 'old', status: 'replaced', replacedBy: 'erased-newer' }),
        ]

        const old = useJobsStore().libraryImportJobs.find((job) => job.id.endsWith('old'))!

        expect(old.action?.disabledReason).not.toContain('another browser')
      })

      it('does not say from another browser when this browser started the replacing scan', () => {
        libraryImport.scanHistory = [
          scanTask({ jobExternalId: 'old', status: 'replaced', replacedBy: 'newer' }),
          scanTask({ jobExternalId: 'newer', startedAt: '2026-08-08T10:50:00Z' }),
        ]

        const old = useJobsStore().libraryImportJobs.find((job) => job.id.endsWith('old'))!

        expect(old.action?.disabledReason).not.toContain('another browser')
      })
    })

    it('lists the scans apart, for the Library Import scan history', () => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'c', rootFolderId: 9, folderName: 'C' })
      libraryImport.scanHistory = [scanTask({ jobExternalId: 'b', status: 'done', itemCount: 2 })]

      const store = useJobsStore()

      expect(store.libraryImportJobs.map((job) => job.id)).toEqual([
        'library-import-scan-c',
        'library-import-scan-b',
      ])
      expect(store.libraryImportJobs).toEqual(
        store.jobs.filter((job) => job.kind === 'library-import-scan'),
      )
    })

    // Nothing to lose in an older failed or canceled scan once its folder has a newer one
    it.each([
      ['failed', 'This scan has no results: it failed'],
      ['canceled', 'This scan has no results: it was canceled'],
    ] as const)(
      'makes an older %s scan of a folder stale once a newer scan is there',
      (status, reason) => {
        libraryImport.scanTask = scanTask({ jobExternalId: 'new', status: 'starting' })
        libraryImport.scanHistory = [scanTask({ jobExternalId: 'old', status })]

        const [newer, older] = useJobsStore().jobs

        expect(newer).toMatchObject({ stale: false, action: { kind: 'follow' } })
        expect(older).toMatchObject({
          stale: true,
          to: undefined,
          action: { kind: 'results', to: undefined, disabledReason: reason },
        })
      },
    )

    // The server still has its results: only the server says otherwise, the page does not infer it
    it('keeps an older done scan current, whatever the newer scan of its folder does', () => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'new', status: 'failed' })
      libraryImport.scanHistory = [scanTask({ jobExternalId: 'old', status: 'done', itemCount: 2 })]

      const older = useJobsStore().jobs[1]

      expect(older).toMatchObject({
        stale: false,
        to: { name: 'library-import', query: { rootFolder: '7' } },
      })
    })

    it('shows a queued scan as queued, and cancelable', () => {
      libraryImport.scanTask = scanTask({ status: 'queued' })

      expect(useJobsStore().jobs[0]).toMatchObject({
        status: 'queued',
        title: 'Scanning Audiobooks A for unmatched files',
        active: true,
        cancelable: true,
        action: { kind: 'follow' },
      })
    })

    // The cancel is on its way: running until the server answers. Cancel stays shown (hiding it
    // moves the row's buttons), blocked with the reason
    it('shows a canceling scan as still active, with its Cancel blocked and saying why', () => {
      libraryImport.scanTask = scanTask({ status: 'canceling' })

      expect(useJobsStore().jobs[0]).toMatchObject({
        status: 'running',
        title: 'Canceling the scan of Audiobooks A',
        active: true,
        cancelable: true,
        cancelBlockedReason: 'The cancel is on its way to the server',
      })
    })

    it('blocks no Cancel of a scan that runs', () => {
      libraryImport.scanTask = scanTask({ status: 'running' })

      expect(useJobsStore().jobs[0]!.cancelBlockedReason).toBeUndefined()
    })

    it("keeps each folder's latest scan current", () => {
      libraryImport.scanTask = scanTask({ jobExternalId: 'b', rootFolderId: 9, folderName: 'B' })
      libraryImport.scanHistory = [scanTask({ jobExternalId: 'a', status: 'done', itemCount: 1 })]

      const older = useJobsStore().jobs[1]

      expect(older).toMatchObject({
        stale: false,
        to: { name: 'library-import', query: { rootFolder: '7' } },
        action: { kind: 'results', label: 'See job results', disabledReason: undefined },
      })
    })

    it.each([
      [
        { status: 'done', itemCount: 14 } as const,
        'done',
        'Scan of Audiobooks A finished',
        '14 unmatched books',
      ],
      [
        { status: 'done', itemCount: 1 } as const,
        'done',
        'Scan of Audiobooks A finished',
        '1 unmatched book',
      ],
      [
        { status: 'failed', error: 'Root unavailable' } as const,
        'failed',
        'Scan of Audiobooks A failed',
        'Root unavailable',
      ],
      // The server restarted while it ran: it never finished, whatever the count says
      [
        { status: 'invalid', itemCount: 0 } as const,
        'done',
        'Scan of Audiobooks A is no longer known to the server',
        'Library Import · the server has no trace of it',
      ],
      // Nothing in its error: the page says why from the reason (its start was never answered)
      [
        { status: 'failed', error: null, errorReason: 'start-unanswered' } as const,
        'failed',
        'Scan of Audiobooks A failed',
        'The server did not answer the start of this scan, even after several tries. Scan again once the connection is back.',
      ],
      [
        { status: 'canceled' } as const,
        'canceled',
        'Scan of Audiobooks A canceled',
        'Library Import',
      ],
    ])('reports how it ended (%o)', (overrides, status, title, message) => {
      libraryImport.scanTask = scanTask(overrides)

      expect(useJobsStore().jobs[0]).toMatchObject({
        status,
        title,
        message,
        active: false,
        cancelable: false,
      })
    })

    it('names a folder it does not know "root folder"', () => {
      libraryImport.scanTask = scanTask({ folderName: null })

      expect(useJobsStore().jobs[0]?.title).toBe('Scanning root folder for unmatched files')
    })
  })

  it('lists a move with its book, phase, target and progress, linked to the book', () => {
    moveJobs.trackedJobs = [
      {
        jobId: 'm1',
        audiobookId: 42,
        status: 'Running',
        progress: 42.4,
        phase: 'Copying',
        target: '/new',
      },
      { jobId: 'm2', status: 'Queued', progress: 0 },
    ]

    const jobs = useJobsStore().jobs

    expect(jobs[0]).toMatchObject({
      id: 'move-m1',
      kind: 'move',
      title: 'Moving Dune',
      message: 'Copying to /new',
      status: 'running',
      progress: 42.4,
      active: true,
      to: { name: 'audiobook-detail', params: { id: '42' } },
    })
    expect(jobs[1]).toMatchObject({ title: 'Moving audiobook', status: 'queued', to: undefined })
  })

  // For now the job log holds Library Import scans and moves; folder scans and deletes toast
  it('lists no folder scan nor delete', () => {
    useScanNotificationsStore().registerManualScan('s1', 42)
    const deletes = useLibraryDeleteOperationsStore()
    deletes.beginBulk(4)
    deletes.beginSingle(42, 'Dune')

    const store = useJobsStore()

    expect(store.jobs).toEqual([])
    expect(store.hasActiveJobs).toBe(false)
  })

  it('knows whether a job is running, for the spinning cog', () => {
    const store = useJobsStore()
    expect(store.hasActiveJobs).toBe(false)

    libraryImport.scanTask = scanTask({ status: 'done', itemCount: 0 })
    expect(store.hasActiveJobs).toBe(false)

    libraryImport.scanTask = scanTask()
    expect(store.hasActiveJobs).toBe(true)

    libraryImport.scanTask = null
    moveJobs.trackedJobs = [{ jobId: 'm1', status: 'Running', progress: 1 }]
    expect(store.hasActiveJobs).toBe(true)
  })

  it('dismisses a stale Library Import scan through its store', () => {
    libraryImport.scanTask = scanTask({ status: 'done', itemCount: 1 })
    libraryImport.scanHistory = [scanTask({ jobExternalId: 'old', status: 'canceled' })]
    const store = useJobsStore()

    store.dismiss('library-import-scan-old')

    expect(libraryImport.dismissScan).toHaveBeenCalledWith('old')
  })

  // A folder's latest scan is what the folder shows: it stays until it is stale
  it('never dismisses the latest scan of a folder', () => {
    libraryImport.scanTask = null
    libraryImport.scanHistory = [
      scanTask({ jobExternalId: 'latest', status: 'done', itemCount: 1 }),
    ]
    libraryImport.dismissScan.mockReset()
    libraryImport.deleteScans.mockReset()
    const store = useJobsStore()

    store.dismiss('library-import-scan-latest')

    expect(libraryImport.dismissScan).not.toHaveBeenCalled()
  })

  // Every stale scan goes; each folder's latest scan stays, whatever its state, since it is what
  // the folder shows
  it('clears every stale scan and keeps the latest scan of each folder', () => {
    libraryImport.scanTask = scanTask({ jobExternalId: 'running' })
    libraryImport.scanHistory = [
      scanTask({ jobExternalId: 'done', rootFolderId: 8, status: 'done', itemCount: 1 }),
      scanTask({ jobExternalId: 'failed', rootFolderId: 9, status: 'failed' }),
      scanTask({ jobExternalId: 'canceled', rootFolderId: 10, status: 'canceled' }),
      scanTask({ jobExternalId: 'replaced', status: 'replaced', itemCount: 1 }),
      scanTask({ jobExternalId: 'gone', rootFolderId: 11, status: 'expired', itemCount: 1 }),
      scanTask({ jobExternalId: 'lost', rootFolderId: 12, status: 'invalid', itemCount: 1 }),
    ]
    libraryImport.deleteScans.mockReset()
    const store = useJobsStore()

    expect(store.staleJobIds).toEqual([
      'library-import-scan-replaced',
      'library-import-scan-gone',
      'library-import-scan-lost',
    ])
    store.clearStaleJobs()

    expect(libraryImport.deleteScans).toHaveBeenCalledExactlyOnceWith(['replaced', 'gone', 'lost'])
  })

  it('has the Library Import store check which scans still have their results', () => {
    libraryImport.checkScanResults.mockReset()

    useJobsStore().checkScanResults()

    expect(libraryImport.checkScanResults).toHaveBeenCalledTimes(1)
  })

  it('cancels a running Library Import scan', async () => {
    libraryImport.scanTask = scanTask()

    await useJobsStore().cancel('library-import-scan-a')

    expect(libraryImport.cancelScan).toHaveBeenCalledWith('a')
  })

  describe('description', () => {
    it('names the root dir a Library Import scan scans', () => {
      libraryImport.scanTask = scanTask({ folderPath: '/media/audiobooks' })
      libraryImport.scanHistory = [
        scanTask({ jobExternalId: 'old', status: 'done', folderPath: undefined }),
      ]

      const [current, saved] = useJobsStore().jobs

      expect(current?.description).toBe('Scan root dir: /media/audiobooks')
      // Saved before scans kept their path: its name
      expect(saved?.description).toBe('Scan root dir: Audiobooks A')
    })

    it('describes a move', () => {
      moveJobs.trackedJobs = [
        { jobId: 'm1', audiobookId: 42, status: 'Running', progress: 1, target: '/new' },
      ]

      expect(useJobsStore().jobs.find((job) => job.id === 'move-m1')?.description).toBe(
        'Move Dune to /new',
      )
    })
  })

  describe('job notifications, apart from the job log', () => {
    beforeEach(() => sessionStorage.clear())

    // A running Library Import scan, and an ended one of another folder
    function endedAndRunning() {
      libraryImport.scanTask = scanTask({ jobExternalId: 'running' })
      libraryImport.scanHistory = [
        scanTask({ jobExternalId: 'ended', rootFolderId: 8, status: 'done', itemCount: 1 }),
      ]
    }
    const RUNNING = 'library-import-scan-running'
    const ENDED = 'library-import-scan-ended'

    it('lists every job of the log until it is dismissed from the notifications', () => {
      endedAndRunning()
      const store = useJobsStore()

      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING, ENDED])

      store.dismissNotification(ENDED)

      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING])
      expect(store.jobs.map((job) => job.id)).toEqual([RUNNING, ENDED])
    })

    it('clears the notifications only, and shows a running job again when it ends', () => {
      endedAndRunning()
      const store = useJobsStore()

      store.clearNotifications()

      expect(store.notificationJobs).toEqual([])
      expect(store.jobs).toHaveLength(2)
      // Only hidden: nothing is erased
      expect(libraryImport.deleteScans).not.toHaveBeenCalled()
      expect(libraryImport.dismissScan).not.toHaveBeenCalled()

      libraryImport.scanTask = scanTask({ jobExternalId: 'running', status: 'done', itemCount: 1 })
      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING])
    })

    it('hides a running job, which goes on, until it ends', () => {
      endedAndRunning()
      const store = useJobsStore()

      store.dismissNotification(RUNNING)
      expect(store.notificationJobs.map((job) => job.id)).toEqual([ENDED])
      expect(store.jobs.find((job) => job.id === RUNNING)?.active).toBe(true)

      libraryImport.scanTask = scanTask({ jobExternalId: 'running', status: 'done', itemCount: 1 })
      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING, ENDED])
    })

    it('remembers what was hidden after a reload', () => {
      endedAndRunning()
      useJobsStore().dismissNotification(ENDED)

      setActivePinia(createPinia())
      endedAndRunning()

      expect(useJobsStore().notificationJobs.map((job) => job.id)).toEqual([RUNNING])
    })

    it('drops from the notifications a job removed from the log', () => {
      endedAndRunning()
      // Only a stale scan leaves the log
      libraryImport.scanHistory = [{ ...libraryImport.scanHistory[0]!, status: 'expired' }]
      libraryImport.dismissScan.mockImplementation((jobExternalId: string) => {
        libraryImport.scanHistory = libraryImport.scanHistory.filter(
          (historyScan) => historyScan.jobExternalId !== jobExternalId,
        )
      })
      const store = useJobsStore()

      store.dismiss(ENDED)

      expect(store.notificationJobs.map((job) => job.id)).toEqual([RUNNING])
    })
  })
})
