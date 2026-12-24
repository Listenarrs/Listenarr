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
import { flushPromises } from '@vue/test-utils'
import {
  FOLDER_1_PATH,
  deferred,
  disposeStores,
  failedEvent,
  newStore,
  nextJobExternalIds,
  otherBrowser,
  ownOtherTab,
  queuedEvent,
  refusal,
  resetHarness,
  runningEvent,
  sentCommands,
  server,
  serverPushes,
  startAnswer,
} from './support/libraryImportScanHarness'

vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

const blockedBy = { rootFolderPath: '/srv/2', startedAt: '2026-10-21T09:59:00Z' }

describe('starting a scan: the page makes the scan id, the server answers what became of it', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  it('shows the scan as starting under the id it made until the server answers, then as running', async () => {
    const answer = deferred<unknown>()
    server.commandAnswers.set('start', () => answer.promise)
    const store = await newStore()

    const started = store.triggerScan(1)
    await flushPromises()

    expect(sentCommands('start')).toEqual([{ rootFolderId: 1, jobExternalId: 'job-1' }])
    expect(store.scanTask).toMatchObject({
      jobExternalId: 'job-1',
      rootFolderId: 1,
      folderName: 'Folder 1',
      status: 'starting',
    })
    expect(store.scanTaskActive).toBe(true)
    expect(store.scanStatus).toBe('scanning')

    answer.resolve(startAnswer('job-1'))
    expect(await started).toBe(true)

    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'running' })
  })

  it('shows the folder it scans, whatever the page showed', async () => {
    server.commandAnswers.set('start', () => startAnswer('job-1'))
    const store = await newStore()

    await store.triggerScan(2)

    expect(store.rootFolderId).toBe(2)
  })

  it('puts a scan the server queued in waiting for the user, behind the job ahead, and notes this tab was answered', async () => {
    server.commandAnswers.set('start', () => startAnswer('job-1', { outcome: 'queued', blockedBy }))
    const store = await newStore()

    await store.triggerScan(1)

    expect(store.scanTask).toMatchObject({
      status: 'queued',
      waitingForUser: { reason: 'queued', blockedBy },
    })
    expect(store.waitingAnsweredFor).toBe('job-1')
  })

  it('has this browser own scan waiting in another tab too, without noting that tab was answered', async () => {
    const store = await newStore()

    serverPushes(queuedEvent('theirs', { blockedBy }, { origin: ownOtherTab }))

    expect(store.scanTask).toMatchObject({
      jobExternalId: 'theirs',
      status: 'queued',
      waitingForUser: { blockedBy },
    })
    expect(store.waitingAnsweredFor).toBeNull()
  })

  it('follows the scan another browser had running on the folder, as the one it joined', async () => {
    server.commandAnswers.set('start', () =>
      startAnswer('theirs', {
        outcome: 'joined',
        origin: otherBrowser,
        joinedBy: [{ browserId: 'browser-own', sessionId: 'tab-own' }],
      }),
    )
    server.queryAnswers.set('list', () => ({
      jobs: [],
      latestEventId: null,
      bootTimestamp: 1,
      eventReplayLimit: 300,
    }))
    const store = await newStore()
    serverPushes(
      runningEvent(
        'theirs',
        { rootFolderPath: FOLDER_1_PATH, startedAt: '2026-10-21T10:00:00Z' },
        { origin: otherBrowser },
      ),
    )

    await store.triggerScan(1)

    expect(store.scanTask).toMatchObject({
      jobExternalId: 'theirs',
      status: 'running',
      joined: true,
    })
    expect(store.scanTask!.startedElsewhere).toBeFalsy()
  })

  it('starts nothing while its own scan runs, and says so', async () => {
    server.commandAnswers.set('start', () => startAnswer('job-1'))
    const store = await newStore()
    await store.triggerScan(1)

    const started = await store.triggerScan(2)

    expect(started).toBe(false)
    expect(sentCommands('start')).toHaveLength(1)
  })

  it('can scan again once its scan ended', async () => {
    server.commandAnswers.set('start', (payload) =>
      startAnswer((payload as { jobExternalId: string }).jobExternalId),
    )
    const store = await newStore()
    await store.triggerScan(1)
    serverPushes(failedEvent('job-1', { error: 'x' }))

    expect(await store.triggerScan(2)).toBe(true)

    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', rootFolderId: 2 })
  })

  it("ends failed with the server's own words when it refuses the start", async () => {
    server.commandAnswers.set('start', () => {
      throw refusal('root_folder_scan_unavailable', 'The folder is not readable')
    })
    const store = await newStore()

    await store.triggerScan(1)

    expect(store.scanTask).toMatchObject({
      status: 'failed',
      error: 'The folder is not readable',
      errorReason: 'folder-inaccessible',
      startRefused: true,
    })
    expect(store.scanTaskActive).toBe(false)
  })

  it('shows the start in progress, not the failure of the start before, when the user scans again', async () => {
    nextJobExternalIds('job-1', 'job-2')
    server.commandAnswers.set('start', () => {
      throw refusal('root_folder_scan_unavailable', 'The folder is not readable')
    })
    const store = await newStore()
    await store.triggerScan(1)
    expect(store.scanTask?.status).toBe('failed')

    const answer = deferred<unknown>()
    server.commandAnswers.set('start', () => answer.promise)
    void store.triggerScan(1)
    await flushPromises()

    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'starting' })
  })

  it('ends failed, and tells the server once, when nothing answers the start', async () => {
    server.commandAnswers.set('start', () => {
      throw new Error('Network error')
    })
    server.commandAnswers.set('fail', () => ({ status: 'Failed', ...startAnswer('job-1') }))
    const store = await newStore()

    await store.triggerScan(1)

    expect(store.scanTask).toMatchObject({
      jobExternalId: 'job-1',
      status: 'failed',
      errorReason: 'start-unanswered',
    })
    expect(sentCommands('fail')).toEqual([{ jobExternalId: 'job-1', reason: 'start-unanswered' }])
  })

  it('cancels the scan once the server answered its start, when canceled while it starts', async () => {
    const answer = deferred<unknown>()
    server.commandAnswers.set('start', () => answer.promise)
    server.commandAnswers.set('cancel', () => startAnswer('job-1', { status: 'Canceled' }))
    const store = await newStore()
    const started = store.triggerScan(1)
    await flushPromises()

    await store.cancelScan('job-1')
    expect(store.scanTask?.status).toBe('canceling')
    expect(sentCommands('cancel')).toEqual([])

    answer.resolve(startAnswer('job-1'))
    await started
    await flushPromises()

    expect(sentCommands('cancel')).toEqual([{ jobExternalId: 'job-1' }])
  })

  it('does not cancel the scan another browser ran, when canceled while its start joins it', async () => {
    const answer = deferred<unknown>()
    server.commandAnswers.set('start', () => answer.promise)
    const store = await newStore()
    const started = store.triggerScan(1)
    await flushPromises()
    await store.cancelScan('job-1')

    answer.resolve(
      startAnswer('theirs', {
        outcome: 'joined',
        origin: otherBrowser,
        joinedBy: [{ browserId: 'browser-own', sessionId: 'tab-own' }],
      }),
    )
    await started
    await flushPromises()

    expect(sentCommands('cancel')).toEqual([])
  })

  it("keeps another browser's scan out of the page's current scan: it is in the history", async () => {
    const store = await newStore()
    await store.initFromRootFolder(1)

    serverPushes(
      runningEvent(
        'theirs',
        { rootFolderPath: FOLDER_1_PATH, startedAt: '2026-10-21T10:00:00Z' },
        { origin: otherBrowser },
      ),
    )

    expect(store.scanTask).toBeNull()
    expect(store.scanHistory.map((scan) => [scan.jobExternalId, scan.startedElsewhere])).toEqual([
      ['theirs', true],
    ])
    expect(store.elsewhereScanning).toBe(true)
  })

  it('knows the scan it started in this tab after the page opens again, from the server', async () => {
    nextJobExternalIds('job-9')
    const store = await newStore()

    serverPushes(
      runningEvent('job-9', { rootFolderPath: FOLDER_1_PATH, startedAt: '2026-10-21T10:00:00Z' }),
    )

    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-9', status: 'running' })
  })
})
