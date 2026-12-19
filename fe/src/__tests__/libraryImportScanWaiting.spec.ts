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
import {
  canceledEvent,
  completedEvent,
  disposeStores,
  newStore,
  ownOtherTab,
  queuedEvent,
  resetHarness,
  runningEvent,
  scanEvent,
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

const BLOCKED_BY = { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:30:00Z' }

// The job that comes ahead of the page's own once the first one ended
const NEXT_BLOCKED_BY = { rootFolderPath: '/srv/third', startedAt: '2026-10-21T10:35:00Z' }

// The server's answer to the click: the page's own job behind another folder's (queued)
async function waitingStore() {
  server.commandAnswers.set('start', () =>
    startAnswer('job-1', { outcome: 'queued', blockedBy: BLOCKED_BY }),
  )
  const store = await newStore()
  await store.triggerScan(1)
  return store
}

describe('a Library Import scan that waits for another job', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  describe('the job ahead of it in the queue', () => {
    it.each([
      ['starts running', () => runningEvent('job-1', { settledAutomatically: true })],
      [
        'finishes before it is seen running',
        () => completedEvent('job-1', 1, { settledAutomatically: true }),
      ],
    ])('says the server settled it when its turn came and it %s', async (_, endEvent) => {
      const store = await waitingStore()
      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })

      serverPushes(endEvent())

      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.scanTask?.resolvedAutomatically).toBe('started-after-wait')
    })

    it('keeps what it waited behind once its turn came', async () => {
      const store = await waitingStore()

      serverPushes(runningEvent('job-1'))

      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.scanTask?.waitedBehind).toBe(BLOCKED_BY.rootFolderPath)
    })

    it('stops waiting without a word when it ends without ever running', async () => {
      const store = await waitingStore()

      serverPushes(canceledEvent('job-1'))

      expect(store.scanTask?.status).toBe('canceled')
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })

    it('names the job ahead of it as the server says now, while it stays queued', async () => {
      const store = await waitingStore()

      serverPushes(scanEvent('job-1', { status: 'Queued', blockedBy: NEXT_BLOCKED_BY }))

      expect(store.scanTask?.waitingForUser?.blockedBy).toEqual(NEXT_BLOCKED_BY)
    })

    it('stays waiting while it is queued', async () => {
      const store = await waitingStore()

      serverPushes(scanEvent('job-1', { status: 'Queued', blockedBy: BLOCKED_BY }))

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })
    })
  })

  // The toast "needs your attention" is for the tab whose start the server recorded, once: another tab
  // of the browser only shows the scan, waiting like the first
  describe('the tab that started it', () => {
    it('knows the scan was put in waiting', async () => {
      const store = await waitingStore()

      expect(store.waitingAnsweredFor).toBe('job-1')
    })

    it('is not a tab that only found the scan waiting: another tab of the browser started it', async () => {
      const store = await newStore()

      serverPushes(queuedEvent('job-1', { blockedBy: BLOCKED_BY }, { origin: ownOtherTab }))

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })
      expect(store.waitingAnsweredFor).toBeNull()
    })

    it('is the same tab after a reload: the server remembers which tab started the scan', async () => {
      const store = await newStore()

      serverPushes(queuedEvent('job-1', { blockedBy: BLOCKED_BY }))

      expect(store.waitingAnsweredFor).toBe('job-1')
    })
  })

  // Queue my scan: the user decided, so the server settles nothing for them afterwards
  describe('once the user decided', () => {
    const answered = () =>
      startAnswer('job-1', { acknowledgedBy: { browserId: 'browser-own', sessionId: 'tab-own' } })

    it('tells the server, and forgets that the scan waits once it answers', async () => {
      const store = await waitingStore()
      server.commandAnswers.set('acknowledge', () => ({ ...answered(), status: 'Queued' }))

      await store.stopWaitingForUser('job-1')

      expect(sentCommands('acknowledge')).toEqual([{ jobExternalId: 'job-1' }])
      expect(store.scanTask?.waitingForUser).toBeUndefined()
      expect(store.scanTask).toMatchObject({ jobExternalId: 'job-1', status: 'queued' })
    })

    it('forgets that the scan waits when another tab answered', async () => {
      const store = await waitingStore()

      serverPushes(
        scanEvent('job-1', {
          status: 'Queued',
          blockedBy: BLOCKED_BY,
          acknowledgedBy: ownOtherTab,
        }),
      )

      expect(store.scanTask?.waitingForUser).toBeUndefined()
    })

    it('keeps what it waits behind, for the Jobs page to say what it waited for', async () => {
      const store = await waitingStore()
      server.commandAnswers.set('acknowledge', () => ({ ...answered(), status: 'Queued' }))

      await store.stopWaitingForUser('job-1')

      expect(store.scanTask?.waitedBehind).toBe(BLOCKED_BY.rootFolderPath)
    })

    it('settles nothing when the job ahead of a queued scan starts it', async () => {
      const store = await waitingStore()
      server.commandAnswers.set('acknowledge', () => ({ ...answered(), status: 'Queued' }))
      await store.stopWaitingForUser('job-1')

      serverPushes(runningEvent('job-1', { acknowledgedBy: ownOtherTab }))

      expect(store.scanTask?.status).toBe('running')
      expect(store.scanTask?.resolvedAutomatically).toBeUndefined()
    })

    it('does not break when the server cannot be reached: the scan goes on waiting', async () => {
      const store = await waitingStore()
      server.commandAnswers.delete('acknowledge')

      await store.stopWaitingForUser('job-1')

      expect(store.scanTask?.waitingForUser).toMatchObject({ reason: 'queued' })
    })
  })
})
