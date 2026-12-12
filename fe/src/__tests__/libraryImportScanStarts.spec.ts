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
import { flushPromises } from '@vue/test-utils'
import { getActivePinia } from 'pinia'
import { START_RETRY_MS } from '@/utils/libraryImportScanTask'
import {
  cancelUnmatchedScan,
  completed,
  deferred,
  getSavedUnmatchedFiles,
  disposeStores,
  failUnmatchedScan,
  getUnmatchedScanStatus,
  httpError,
  networkError,
  newStore,
  otherTabSaved,
  reconnect,
  resetHarness,
  running,
  saveHistory,
  savedScan,
  savedTask,
  saveTask,
  scanUnmatchedFiles,
  serverSays,
  unmatchedFile,
} from './support/libraryImportScanHarness'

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

const FAKE_TIMERS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] as const
const BLOCKED_BY = { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:30:00Z' }

// Every lock request resolves its change, but the nth, which fails as a lost lock; the count so far
function failLockRequest(failingRequest: number): () => number {
  let lockRequests = 0
  vi.stubGlobal('navigator', {
    ...navigator,
    locks: {
      request: (_name: string, change: () => unknown) =>
        ++lockRequests === failingRequest
          ? Promise.reject(new Error('lock lost'))
          : Promise.resolve().then(change),
    },
  })
  return () => lockRequests
}

describe('starting a Library Import scan', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  it('saves the scan starting, with no try counted, before the start is sent', async () => {
    const store = await newStore()
    let savedWhenSent: unknown = null
    scanUnmatchedFiles.mockImplementation((_folder: number, jobExternalId: string) => {
      savedWhenSent = savedTask()
      return Promise.resolve({ jobExternalId, outcome: 'started' })
    })

    await store.triggerScan(1)

    expect(scanUnmatchedFiles).toHaveBeenCalledExactlyOnceWith(1, 'job-1')
    expect(savedWhenSent).toMatchObject({
      jobExternalId: 'job-1',
      status: 'starting',
      startTries: 0,
    })
  })

  describe('what the server answers', () => {
    it('runs it next when it started a job of its own and no other is active', async () => {
      const store = await newStore()

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.scanTask?.startTries).toBeUndefined()
    })

    it('queues it, and says which job it waits for, when another job is active ahead of it', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'job-1',
        outcome: 'queued',
        blockedBy: BLOCKED_BY,
      })
      serverSays((jobExternalId) => ({ jobExternalId, status: 'Queued', items: [] }))

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject({
        jobExternalId: 'job-1',
        status: 'queued',
        waitingForUser: { reason: 'queued', blockedBy: BLOCKED_BY },
      })
      expect(savedTask()).toMatchObject({ waitingForUser: { reason: 'queued' } })
    })

    it('follows the scan it joined under that scan id, and keeps its own id for later', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'other-job',
        outcome: 'joined',
        blockedBy: BLOCKED_BY,
      })

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject({
        jobExternalId: 'other-job',
        ownJobExternalId: 'job-1',
        rootFolderId: 1,
        status: 'running',
        joined: true,
        waitingForUser: { reason: 'joined', blockedBy: BLOCKED_BY },
      })
      expect([store.scanTask, ...store.scanHistory].map((task) => task!.jobExternalId)).toEqual([
        'other-job',
      ])
      await vi.waitFor(() => expect(getUnmatchedScanStatus).toHaveBeenCalledWith('other-job'))
    })

    // Its cancel failed earlier and it ran on: joined again, it is the current scan, listed once
    it('never lists twice a joined scan the session already holds', async () => {
      saveHistory([savedScan({ jobExternalId: 'other-job', status: 'canceling' })])
      const store = await newStore()
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'other-job',
        outcome: 'joined',
        blockedBy: BLOCKED_BY,
      })

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject({ jobExternalId: 'other-job', status: 'running' })
      expect(store.scanHistory.some((task) => task.jobExternalId === 'other-job')).toBe(false)
      const savedHistory = JSON.parse(
        localStorage.getItem('listenarr.libraryImport.scanHistory.v2') ?? '[]',
      )
      expect(
        savedHistory.some((task: { jobExternalId: string }) => task.jobExternalId === 'other-job'),
      ).toBe(false)
    })

    // Canceled before the answer said it joined another browser's scan: that scan is not this
    // page's to cancel, and its own start never made a job
    it('does not cancel the scan it joined when its start was canceled meanwhile', async () => {
      const store = await newStore()
      const start = deferred<{ jobExternalId: string; outcome: string }>()
      scanUnmatchedFiles.mockReturnValue(start.promise)

      const scan = store.triggerScan(1)
      await store.cancelScan()
      start.resolve({ jobExternalId: 'other-job', outcome: 'joined' })
      await scan
      await flushPromises()

      expect(cancelUnmatchedScan).not.toHaveBeenCalledWith('other-job')
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'canceled' })
    })

    it('shows the results of the scan it joined', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'other-job',
        outcome: 'joined',
        blockedBy: BLOCKED_BY,
      })
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))

      await store.triggerScan(1)

      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))
      expect(Object.keys(store.items)).toEqual(['/srv/1/A.mp3'])
    })
  })

  // The server's own refusal is an answer: the scan failed, and nothing is asked or sent again
  // The server replaces a folder's earlier scans when a new job of it starts, and drops their results
  describe('a start of a folder that has earlier scans', () => {
    const OLD_RESULTS = {
      items: [unmatchedFile('/srv/old.mp3')],
      lastScannedAt: '2026-10-21T10:42:00Z',
    }
    const doneScan = (jobExternalId: string, rootFolderId: number) =>
      savedScan({ jobExternalId, rootFolderId, status: 'done', finishedAt: '2026-10-21T10:42:00Z' })

    // Folder 1 shows the saved results of its done scan 'old'; folder 2 has a done scan 'other'
    async function folderShowingOldResults() {
      saveHistory([doneScan('old', 1), doneScan('other', 2)])
      getSavedUnmatchedFiles.mockResolvedValue(OLD_RESULTS)
      const store = await newStore()
      await store.initFromRootFolder(1)
      expect(Object.keys(store.items)).toEqual(['/srv/old.mp3'])
      // The server's answers: the new job runs, the old one is replaced by it
      serverSays((jobExternalId) =>
        jobExternalId === 'old'
          ? { jobExternalId, status: 'Replaced', replacedBy: 'job-1' }
          : jobExternalId === 'other'
            ? completed('other')
            : running(jobExternalId),
      )
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })
      getUnmatchedScanStatus.mockClear()
      return store
    }

    it.each([
      ['started', {}],
      ['queued', { blockedBy: BLOCKED_BY }],
    ])(
      'asks about the done scans of the folder once its own start is %s',
      async (outcome, extra) => {
        const store = await folderShowingOldResults()
        scanUnmatchedFiles.mockResolvedValueOnce({ jobExternalId: 'job-1', outcome, ...extra })

        await store.triggerScan(1)

        await vi.waitFor(() =>
          expect(store.scanHistory.find((scan) => scan.jobExternalId === 'old')).toMatchObject({
            status: 'replaced',
            replacedBy: 'job-1',
          }),
        )
        // Another folder's scans are not the new job's to replace
        expect(getUnmatchedScanStatus).not.toHaveBeenCalledWith('other')
      },
    )

    // Canary's rule: the rows shown stay (and Start Matching goes on) until the new scan ends. The older
    // scan turning replaced must not reload the folder, whose saved results the server dropped
    it('keeps the rows shown while its older scan turns replaced and its new scan runs', async () => {
      const store = await folderShowingOldResults()

      await store.triggerScan(1)
      await vi.waitFor(() =>
        expect(store.scanHistory.find((scan) => scan.jobExternalId === 'old')?.status).toBe(
          'replaced',
        ),
      )
      await flushPromises()

      expect(Object.keys(store.items)).toEqual(['/srv/old.mp3'])
      expect(getSavedUnmatchedFiles).toHaveBeenCalledTimes(1)
    })

    it('asks about nothing and keeps the rows when its start joined a scan', async () => {
      const store = await folderShowingOldResults()
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'job-1',
        outcome: 'joined',
        runsAs: 'other-browser-job',
        blockedBy: BLOCKED_BY,
      })

      await store.triggerScan(1)
      await flushPromises()

      expect(getUnmatchedScanStatus).not.toHaveBeenCalledWith('old')
      expect(Object.keys(store.items)).toEqual(['/srv/old.mp3'])
    })
  })

  describe('a start the server refused', () => {
    it.each([400, 401, 403, 500])('fails for good on a %s', async (status) => {
      vi.useFakeTimers({ toFake: [...FAKE_TIMERS] })
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(httpError(status, { message: 'Not for you' }))

      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(120_000)

      expect(store.scanTask).toMatchObject({
        status: 'failed',
        errorReason: 'start-failed',
        error: 'Not for you',
      })
      expect(store.scanTask?.finishedAt).not.toBeNull()
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      expect(failUnmatchedScan).not.toHaveBeenCalled()
    })

    it('fails for good when the id belongs to another folder', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(
        httpError(409, {
          code: 'unmatched_scan_job_external_id_conflict',
          message: 'Other folder',
        }),
      )

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'start-failed' })
    })

    it('says the folder cannot be opened, in the server’s words', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(
        httpError(409, {
          message: 'This folder is not currently available.',
          code: 'root_folder_scan_unavailable',
        }),
      )

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject({
        status: 'failed',
        errorReason: 'folder-inaccessible',
        error: 'This folder is not currently available.',
        startRefused: true,
      })
    })
  })

  // A job id the server already has an end for: its 409 says how the job ended
  describe('a start the server refused because its job already ended', () => {
    const ended = (status: string, extra: object = {}) =>
      httpError(409, {
        code: 'unmatched_scan_job_ended',
        message: 'This job ended',
        jobExternalId: 'job-1',
        status,
        ...extra,
      })

    it.each([
      ['Canceled', {}, { status: 'canceled', errorReason: 'canceled-here' }],
      [
        'Failed',
        { errorReason: 'start-unanswered' },
        { status: 'failed', errorReason: 'start-unanswered' },
      ],
      ['Replaced', { replacedBy: 'newer-job' }, { status: 'replaced', replacedBy: 'newer-job' }],
      ['Expired', {}, { status: 'expired' }],
    ])('takes it as %s', async (status, extra, expected) => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(ended(status, extra))

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject(expected)
      expect(store.scanTaskActive).toBe(false)
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    })
  })

  // No answer at all: the start may or may not have reached the server, so it is asked about
  describe('a start that gets no answer', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: [...FAKE_TIMERS] }))

    const noAnswers = [
      ['the network', networkError()],
      ['a 408', httpError(408)],
      ['a 429', httpError(429)],
      ['a 502', httpError(502)],
      ['a 503', httpError(503)],
      ['a 504', httpError(504)],
    ] as const

    it.each(noAnswers)('counts a try on %s, saved, and stays starting', async (_, failure) => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(failure)

      await store.triggerScan(1)

      expect(store.scanTask).toMatchObject({ status: 'starting', startTries: 1 })
      expect(savedTask()).toMatchObject({ status: 'starting', startTries: 1 })
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    })

    it('asks the status 5 seconds later, and follows the job when the server got it', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(networkError())
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))

      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)

      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('job-1')
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'done' })
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    })

    it.each([
      ['Queued', 'queued'],
      ['Processing', 'running'],
    ])('adopts the job the server says is %s', async (serverStatus, status) => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(networkError())
      // The question is answered; the follower's own first question stays unanswered: what the
      // scan is now is what the answer to the question made it
      getUnmatchedScanStatus
        .mockResolvedValueOnce({
          jobExternalId: 'job-1',
          status: serverStatus,
          blockedBy: BLOCKED_BY,
        })
        .mockReturnValue(new Promise(() => undefined))

      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(store.scanTask?.status).toBe(status)
      expect(store.scanTask?.startTries).toBeUndefined()
      expect(store.scanTask?.waitingForUser).toEqual(
        status === 'queued' ? { reason: 'queued', blockedBy: BLOCKED_BY } : undefined,
      )
    })

    // The start did start a job of its own, the answer to the question just says so late
    it.each([
      ['Queued', 'queued'],
      ['Processing', 'running'],
    ])(
      'asks about the earlier scans of the folder when the job adopted is %s',
      async (serverStatus) => {
        saveHistory([
          savedScan({ jobExternalId: 'old', status: 'done', finishedAt: '2026-10-21T10:42:00Z' }),
        ])
        const store = await newStore()
        scanUnmatchedFiles.mockRejectedValueOnce(networkError())
        getUnmatchedScanStatus.mockImplementation(async (jobExternalId: string) =>
          jobExternalId === 'old'
            ? { jobExternalId, status: 'Replaced', replacedBy: 'job-1' }
            : { jobExternalId, status: serverStatus },
        )

        await store.triggerScan(1)
        await vi.advanceTimersByTimeAsync(5_000)

        expect(store.scanHistory.find((scan) => scan.jobExternalId === 'old')?.status).toBe(
          'replaced',
        )
      },
    )

    it.each([
      ['Canceled', {}, { status: 'canceled', errorReason: 'canceled-here' }],
      [
        'Failed',
        { errorReason: 'start-unanswered' },
        { status: 'failed', errorReason: 'start-unanswered' },
      ],
      ['Replaced', { replacedBy: 'newer-job' }, { status: 'replaced', replacedBy: 'newer-job' }],
      ['Expired', {}, { status: 'expired' }],
    ])('takes the job as %s when the server says so', async (serverStatus, extra, expected) => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(networkError())
      getUnmatchedScanStatus.mockResolvedValue({
        jobExternalId: 'job-1',
        status: serverStatus,
        ...extra,
      })

      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(store.scanTask).toMatchObject(expected)
    })

    // 404 is an answer: the server is there, and does not have the job
    it('sends the start again under the same UUID when the server does not know the job', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(networkError())
      getUnmatchedScanStatus.mockRejectedValueOnce(httpError(404))

      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(scanUnmatchedFiles).toHaveBeenCalledTimes(2)
      expect(scanUnmatchedFiles).toHaveBeenLastCalledWith(1, 'job-1')
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
    })

    it('gives up after 5 tries in a row: failed, and the server told once', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(networkError())
      getUnmatchedScanStatus.mockRejectedValue(networkError())

      await store.triggerScan(1)
      expect(store.scanTask?.startTries).toBe(1)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(store.scanTask).toMatchObject({ status: 'starting', startTries: 4 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'start-unanswered' })
      expect(store.scanTask?.finishedAt).not.toBeNull()
      expect(store.scanTaskActive).toBe(false)
      expect(failUnmatchedScan).toHaveBeenCalledExactlyOnceWith('job-1', 'start-unanswered')
      // One start, four questions: nothing more once it gave up
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(4)
      await vi.advanceTimersByTimeAsync(600_000)
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(4)
      expect(failUnmatchedScan).toHaveBeenCalledOnce()
    })

    // The tries are the ones that got no answer, one after the other: any answer starts them over
    it('counts again from zero after the server answered, even with a 404', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(networkError())
      getUnmatchedScanStatus
        .mockRejectedValueOnce(networkError())
        .mockRejectedValueOnce(networkError())
        .mockRejectedValueOnce(networkError())
        .mockRejectedValueOnce(httpError(404))
        .mockRejectedValue(networkError())

      await store.triggerScan(1)
      // Start (1), three questions (2, 3, 4), then a 404: the server answered
      await vi.advanceTimersByTimeAsync(20_000)
      expect(store.scanTask).toMatchObject({ status: 'starting', startTries: 1 })
      expect(scanUnmatchedFiles).toHaveBeenCalledTimes(2)
      // The start sent again got no answer either (1), then four questions: 5
      await vi.advanceTimersByTimeAsync(15_000)
      expect(store.scanTask).toMatchObject({ status: 'starting', startTries: 4 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'start-unanswered' })
    })

    it('counts a question that fails with a server error as a try with no answer', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(networkError())
      getUnmatchedScanStatus.mockRejectedValue(httpError(500))

      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(20_000)

      expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'start-unanswered' })
    })

    it('fails even when telling the server fails, and does not tell it twice', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValue(networkError())
      getUnmatchedScanStatus.mockRejectedValue(networkError())
      failUnmatchedScan.mockRejectedValue(networkError())

      await store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(600_000)

      expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'start-unanswered' })
      expect(failUnmatchedScan).toHaveBeenCalledOnce()
    })

    // There is no longer any time limit: a start the page keeps trying is not given up on by age
    it('is sent again after a reload, whatever its age', async () => {
      saveTask(
        savedScan({
          status: 'starting',
          jobExternalId: 'uuid-picked',
          startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
          startTries: 0,
        }),
      )
      const store = await newStore()
      getUnmatchedScanStatus.mockRejectedValueOnce(httpError(404))

      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)

      expect(scanUnmatchedFiles).toHaveBeenCalledExactlyOnceWith(1, 'uuid-picked')
      expect(store.scanTask?.status).toBe('running')
    })

    it('stops asking once the store is disposed, leaving no timer', async () => {
      const store = await newStore()
      scanUnmatchedFiles.mockRejectedValueOnce(new Error('Network error'))
      await store.triggerScan(1)
      expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1)

      store.$dispose()

      expect(vi.getTimerCount()).toBe(0)
    })
  })

  // Another tab, or this page before a reload, left the scan starting: whoever syncs it goes on
  describe('a scan left starting', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: [...FAKE_TIMERS] }))

    const startingScan = (extra: object = {}) =>
      savedScan({ status: 'starting', jobExternalId: 'uuid-picked', startTries: 0, ...extra })

    it('is asked about at the first check, and followed when the server got it', async () => {
      saveTask(startingScan())
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/A.mp3'))
      const store = await newStore()

      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)

      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('uuid-picked')
      expect(store.scanTask).toMatchObject({ jobExternalId: 'uuid-picked', status: 'done' })
      expect(scanUnmatchedFiles).not.toHaveBeenCalled()
    })

    it('goes on counting the tries it was left with', async () => {
      saveTask(startingScan({ startTries: 3 }))
      getUnmatchedScanStatus.mockRejectedValue(networkError())
      const store = await newStore()

      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      expect(store.scanTask).toMatchObject({ status: 'starting', startTries: 4 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(store.scanTask).toMatchObject({ status: 'failed', errorReason: 'start-unanswered' })
      expect(failUnmatchedScan).toHaveBeenCalledExactlyOnceWith('uuid-picked', 'start-unanswered')
    })

    it('joins the scan of its folder another browser started meanwhile', async () => {
      saveTask(startingScan())
      getUnmatchedScanStatus.mockRejectedValueOnce(httpError(404))
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'other-job',
        outcome: 'joined',
        blockedBy: BLOCKED_BY,
      })
      const store = await newStore()

      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)

      expect(store.scanTask).toMatchObject({
        jobExternalId: 'other-job',
        ownJobExternalId: 'uuid-picked',
        joined: true,
      })
    })

    it('stays starting while the server cannot be reached, and is asked again later', async () => {
      saveTask(startingScan())
      getUnmatchedScanStatus.mockRejectedValueOnce(networkError())
      const store = await newStore()

      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      expect(store.scanTask?.status).toBe('starting')
      expect(scanUnmatchedFiles).not.toHaveBeenCalled()
      serverSays((jobExternalId) => running(jobExternalId))
      await vi.advanceTimersByTimeAsync(5_000)

      expect(store.scanTask?.status).toBe('running')
    })

    it('retries on a SignalR reconnection', async () => {
      saveTask(startingScan())
      getUnmatchedScanStatus.mockRejectedValueOnce(networkError())
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      expect(store.scanTask?.status).toBe('starting')

      reconnect()
      await vi.advanceTimersByTimeAsync(0)

      expect(store.scanTask?.status).toBe('running')
    })

    // The browser lock failed while the page decided: the start is asked about again at the next
    // check, not left marked as on its way for good
    it('asks again about a starting scan whose decision the lock failed', async () => {
      saveTask(startingScan())
      const lockRequests = failLockRequest(2)
      try {
        const store = await newStore()
        store.checkScanResults()
        await vi.advanceTimersByTimeAsync(0)
        expect(lockRequests()).toBeGreaterThanOrEqual(2)
        expect(store.scanTask?.status).toBe('starting')

        store.checkScanResults()
        await vi.advanceTimersByTimeAsync(0)

        expect(store.scanTask?.status).toBe('running')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('asks again in 5 seconds when the lock failed the claim of the next try', async () => {
      saveTask(startingScan())
      getUnmatchedScanStatus.mockRejectedValueOnce(networkError())
      // 1: the page-open check, 2: its decision (a try with no answer), 3: the claim of the retry
      failLockRequest(3)
      try {
        const store = await newStore()
        store.checkScanResults()
        await vi.advanceTimersByTimeAsync(START_RETRY_MS)
        expect(store.scanTask?.status).toBe('starting')
        expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(1)

        await vi.advanceTimersByTimeAsync(START_RETRY_MS)

        expect(store.scanTask?.status).toBe('running')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('asks again in 5 seconds when the lock failed the answer of its start', async () => {
      // 1: the click's decision, 2: the answer of the start
      failLockRequest(2)
      try {
        const store = await newStore()
        await store.triggerScan(1)
        expect(store.scanTask?.status).toBe('starting')

        await vi.advanceTimersByTimeAsync(START_RETRY_MS)

        expect(getUnmatchedScanStatus).toHaveBeenCalledWith('job-1')
        expect(store.scanTask?.status).toBe('running')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    // A hidden tab's timers are held back: shown again, the scan is asked about at once, not at the
    // next of its 5 seconds
    it('is asked about at once when the tab is shown again', async () => {
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      saveTask(startingScan())
      otherTabSaved()
      await vi.advanceTimersByTimeAsync(0)
      expect(store.scanTask?.status).toBe('starting')
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()

      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)

      expect(getUnmatchedScanStatus).toHaveBeenCalledWith('uuid-picked')
      expect(store.scanTask?.status).toBe('running')
    })

    it('is not asked about by a tab that is still hidden', async () => {
      const store = await newStore()
      store.checkScanResults()
      await vi.advanceTimersByTimeAsync(0)
      saveTask(startingScan())
      otherTabSaved()
      await vi.advanceTimersByTimeAsync(0)
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      try {
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(0)

        expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
        expect(store.scanTask?.status).toBe('starting')
      } finally {
        hidden.mockRestore()
      }
    })
  })

  describe('a store disposed while a start is undecided', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: [...FAKE_TIMERS] }))

    // The start got no answer just as the page went: no try is armed for a page that is gone
    it('arms no try for a start that gets no answer after it', async () => {
      const store = await newStore()
      const start = deferred<never>()
      scanUnmatchedFiles.mockReturnValue(start.promise)
      const scan = store.triggerScan(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
      store.$dispose()

      start.reject(networkError())
      await scan
      await vi.advanceTimersByTimeAsync(START_RETRY_MS * 2)

      expect(vi.getTimerCount()).toBe(0)
      expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      // No try counted for it either: it stays as it was saved, for another tab to pick up
      expect(savedTask()).toMatchObject({
        jobExternalId: 'job-1',
        status: 'starting',
        startTries: 0,
      })
    })

    // The lock fails for a page that is gone: nobody is left to ask again
    it('arms no try when the lock fails after it was disposed', async () => {
      const store = await newStore()
      let lockRequests = 0
      vi.stubGlobal('navigator', {
        ...navigator,
        locks: {
          request: async (_name: string, change: () => unknown) => {
            // The first request decides the click; the second would apply the answer
            if (++lockRequests === 1) return change()
            store.$dispose()
            throw new Error('lock lost')
          },
        },
      })
      try {
        await store.triggerScan(1)
        await vi.advanceTimersByTimeAsync(START_RETRY_MS * 2)

        expect(vi.getTimerCount()).toBe(0)
        expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    // Disposed between the decision to send the start again and the send, a microtask apart: the
    // start is another tab's to pick up
    it('sends no start again when it was disposed just after deciding to', async () => {
      saveTask(savedScan({ status: 'starting', jobExternalId: 'uuid-picked', startTries: 0 }))
      getUnmatchedScanStatus.mockRejectedValue(httpError(404))
      const store = await newStore()
      vi.stubGlobal('navigator', {
        ...navigator,
        locks: {
          request: async (_name: string, change: () => unknown) => {
            const decided = await change()
            // The decision about the starting scan: send again; the page goes right after
            if (decided === true) store.$dispose()
            return decided
          },
        },
      })
      try {
        store.checkScanResults()
        await vi.advanceTimersByTimeAsync(0)

        expect(getUnmatchedScanStatus).toHaveBeenCalledOnce()
        expect(scanUnmatchedFiles).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  it('starts one scan when two Scans of two folders overlap', async () => {
    const store = await newStore()
    const start = deferred<{ jobExternalId: string; outcome: string }>()
    scanUnmatchedFiles.mockReturnValueOnce(start.promise)

    const first = store.triggerScan(2)
    await store.triggerScan(3)
    start.resolve({ jobExternalId: 'job-1', outcome: 'started' })
    await first

    expect(scanUnmatchedFiles).toHaveBeenCalledOnce()
    expect(store.scanTask).toMatchObject({ rootFolderId: 2, status: 'running' })
    expect(store.scanHistory.filter((task) => task.status === 'starting')).toEqual([])
  })

  // A store disposed (the page gone, hot reload) while its start is on its way follows nothing
  it('follows nothing once disposed', async () => {
    const store = await newStore()
    const start = deferred<{ jobExternalId: string; outcome: string }>()
    scanUnmatchedFiles.mockReturnValue(start.promise)

    const scan = store.triggerScan(1)
    store.$dispose()
    start.resolve({ jobExternalId: 'job-1', outcome: 'started' })
    await scan
    await flushPromises()

    expect(getUnmatchedScanStatus).not.toHaveBeenCalled()
    // And nothing was written for the scan that answered after it
    expect(savedTask()).toMatchObject({ jobExternalId: 'job-1', status: 'starting' })
  })
})
