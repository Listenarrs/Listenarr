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
import {
  BOOT,
  own,
  ownOtherTab,
  other,
  event,
  queued,
  setUp,
  listed,
} from './support/scanJobsSetup'

describe('the scans of a tab, from the server events', () => {
  beforeEach(() => sessionStorage.clear())

  it('makes a queued scan from its first event: its folder, its start and the job ahead of it', () => {
    const t = setUp()

    t.jobs.applyEvent(
      queued(0, { blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' } }),
    )

    expect(t.jobs.jobOf('scan-a')).toMatchObject({
      rootFolderId: 1,
      rootFolderPath: '/incoming',
      status: 'queued',
      startedAt: '2026-12-14T10:00:00Z',
      blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' },
      eventId: `${BOOT}-0`,
    })
  })

  it('goes on to running when the worker takes it, with whether it was settled automatically', () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))

    t.jobs.applyEvent(
      event(1, { status: 'Processing', settledAutomatically: true, rootFolderPath: '/incoming' }),
    )

    expect(t.jobs.jobOf('scan-a')).toMatchObject({
      status: 'running',
      blockedBy: null,
      settledAutomatically: true,
    })
  })

  it('ends done with its count and warnings, failed with its error and reason, or canceled', () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.jobs.applyEvent(event(1, { status: 'Completed', count: 3, warningCount: 1 }))
    expect(t.jobs.jobOf('scan-a')).toMatchObject({
      status: 'done',
      itemCount: 3,
      warningCount: 1,
      finishedAt: '2026-12-14T10:30:00.000Z',
    })

    t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'scan-b' }))
    t.jobs.applyEvent(
      event(
        2,
        { status: 'Failed', count: 0, error: 'Folder gone', errorReason: 'folder-unavailable' },
        { jobExternalId: 'scan-b' },
      ),
    )
    expect(t.jobs.jobOf('scan-b')).toMatchObject({
      status: 'failed',
      error: 'Folder gone',
      errorReason: 'folder-unavailable',
    })

    t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'scan-c' }))
    t.jobs.applyEvent(
      event(3, { status: 'Canceled', count: 0, canceled: true }, { jobExternalId: 'scan-c' }),
    )
    expect(t.jobs.jobOf('scan-c')).toMatchObject({ status: 'canceled', canceling: false })
  })

  it('is replaced by the scan that took its place, or expires', () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.jobs.applyEvent(event(1, { status: 'Completed', count: 1 }))

    t.jobs.applyEvent(event(2, { status: 'Replaced', replacedBy: 'scan-z' }))
    expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'replaced', replacedBy: 'scan-z' })

    t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'scan-b' }))
    t.jobs.applyEvent(event(3, { status: 'Expired' }, { jobExternalId: 'scan-b' }))
    expect(t.jobs.jobOf('scan-b')).toMatchObject({ status: 'expired' })
  })

  describe('a scan that is replaced keeps how it ended', () => {
    const replaceEvent = (extra: Record<string, unknown> = {}) =>
      event(10, { status: 'Replaced', replacedBy: 'scan-z', ...extra })

    it.each([
      ['Canceled', 'canceled', null],
      ['Completed', 'done', 2],
    ] as const)(
      'a scan the tab knew %s: its outcome, its own end time and its count',
      async (serverStatus, outcome, count) => {
        const t = setUp()
        t.answers.query.set('list', () => ({
          jobs: [listed('scan-a', { status: serverStatus, itemCount: count, lastChangeBy: other })],
          latestEventId: `${BOOT}-4`,
          bootTimestamp: BOOT,
          eventReplayLimit: 300,
        }))
        await t.jobs.resync(() => true)

        t.jobs.applyEvent(replaceEvent())

        expect(t.jobs.jobOf('scan-a')).toMatchObject({
          status: 'replaced',
          endedAs: outcome,
          finishedAt: '2026-12-14T09:05:00Z',
          itemCount: count,
          lastChangeBy: other,
        })
      },
    )

    it('a scan the tab never saw end: the end the event carries, with its explicit nulls', () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(event(1, { status: 'Processing', rootFolderPath: '/incoming' }))

      t.jobs.applyEvent(
        replaceEvent({
          ended: {
            status: 'Failed',
            completedAt: '2026-12-14T09:07:00Z',
            count: null,
            warningCount: null,
            errorReason: 'folder-unavailable',
            lastChangeBy: ownOtherTab,
          },
        }),
      )

      expect(t.jobs.jobOf('scan-a')).toMatchObject({
        lastChangeBy: ownOtherTab,
        status: 'replaced',
        endedAs: 'failed',
        finishedAt: '2026-12-14T09:07:00Z',
        errorReason: 'folder-unavailable',
      })
    })

    it('a scan the tab saw end: what the tab saw stands over the event', () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(event(1, { status: 'Completed', count: 3, warningCount: 1 }))

      t.jobs.applyEvent(
        replaceEvent({
          ended: {
            status: 'Completed',
            completedAt: '2026-12-14T10:30:00Z',
            count: 3,
            warningCount: 1,
            errorReason: null,
          },
        }),
      )

      expect(t.jobs.jobOf('scan-a')).toMatchObject({
        endedAs: 'done',
        itemCount: 3,
        warningCount: 1,
      })
    })
  })

  it('applies an event only when it is newer than the last one applied to that scan', () => {
    const t = setUp()
    t.jobs.applyEvent(queued(5))
    t.jobs.applyEvent(event(8, { status: 'Completed', count: 2 }))

    // A late one, and a repeat: the scan is never sent back
    t.jobs.applyEvent(event(6, { status: 'Processing', rootFolderPath: '/incoming' }))
    t.jobs.applyEvent(event(8, { status: 'Failed', error: 'x' }))

    expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'done', eventId: `${BOOT}-8` })
  })

  it('copies who acted: its origin, who joined, who answered, and who changed it last', () => {
    const t = setUp()

    t.jobs.applyEvent(
      queued(
        0,
        { joinedBy: [ownOtherTab], acknowledgedBy: other },
        { origin: other, lastChangeBy: ownOtherTab, triggeredBy: ownOtherTab },
      ),
    )

    expect(t.jobs.jobOf('scan-a')).toMatchObject({
      origin: other,
      joinedBy: [ownOtherTab],
      acknowledgedBy: other,
      lastChangeBy: ownOtherTab,
    })
  })

  it('knows whether the last change was its own: it triggered it, so it shows it already', () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0, {}, { triggeredBy: own, lastChangeBy: own }))
    expect(t.jobs.jobOf('scan-a')!.lastChangeOwn).toBe(true)

    t.jobs.applyEvent(event(1, { status: 'Processing' }, { triggeredBy: null }))
    expect(t.jobs.jobOf('scan-a')!.lastChangeOwn).toBe(false)

    t.jobs.applyEvent(event(2, { status: 'Completed', count: 0 }, { triggeredBy: ownOtherTab }))
    expect(t.jobs.jobOf('scan-a')!.lastChangeOwn).toBe(false)
  })

  it('tells its listeners each change with the scan before it, and none for an event it dropped', () => {
    const t = setUp()

    t.jobs.applyEvent(queued(0))
    t.jobs.applyEvent(event(1, { status: 'Processing' }))
    t.jobs.applyEvent(event(1, { status: 'Processing' }))

    expect(t.changes.map((change) => [change.before?.status ?? null, change.job.status])).toEqual([
      [null, 'queued'],
      ['queued', 'running'],
    ])
  })

  it('learns a scan it knows nothing of from the server list when the event holds too little to make it', async () => {
    const t = setUp()
    t.answers.query.set('list', () => ({
      jobs: [
        {
          jobExternalId: 'scan-a',
          rootFolderPath: '/incoming',
          status: 'Completed',
          enqueuedAt: '2026-12-14T09:00:00Z',
          completedAt: '2026-12-14T09:05:00Z',
          itemCount: 2,
          eventId: `${BOOT}-4`,
          origin: other,
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: null,
        },
      ],
      latestEventId: `${BOOT}-4`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))

    t.jobs.applyEvent(event(5, { status: 'Completed', count: 2 }))
    await vi.waitFor(() => expect(t.jobs.jobOf('scan-a')).toBeDefined())

    expect(t.queries.map((query) => query.query)).toEqual(['list'])
    // The event spoke of it: it is news, whatever the list says of when it was found
    expect(t.jobs.jobOf('scan-a')).toMatchObject({
      status: 'done',
      rootFolderId: 1,
      foundAtOpen: false,
    })
  })

  it('keeps a scan it already knows as it is when the list it learnt another scan from is older', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'known' }))
    t.jobs.applyEvent(event(8, { status: 'Completed', count: 4 }, { jobExternalId: 'known' }))
    t.answers.query.set('list', () => ({
      jobs: [
        listed('known', {
          status: 'Processing',
          completedAt: null,
          itemCount: null,
          eventId: `${BOOT}-3`,
        }),
        listed('scan-b', { eventId: `${BOOT}-9` }),
      ],
      latestEventId: `${BOOT}-9`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))

    t.jobs.applyEvent(event(9, { status: 'Completed', count: 2 }, { jobExternalId: 'scan-b' }))
    await vi.waitFor(() => expect(t.jobs.jobOf('scan-b')).toBeDefined())

    expect(t.jobs.jobOf('known')).toMatchObject({ status: 'done', itemCount: 4 })
  })

  it('applies the event that made it learn a scan when the list is older than the event', async () => {
    const t = setUp()
    t.answers.query.set('list', () => ({
      jobs: [
        {
          jobExternalId: 'scan-a',
          rootFolderPath: '/incoming',
          status: 'Processing',
          enqueuedAt: '2026-12-14T09:00:00Z',
          eventId: `${BOOT}-4`,
          origin: other,
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: null,
        },
      ],
      latestEventId: `${BOOT}-4`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))

    t.jobs.applyEvent(event(5, { status: 'Completed', count: 2 }))
    await vi.waitFor(() => expect(t.jobs.jobOf('scan-a')?.status).toBe('done'))

    expect(t.jobs.jobOf('scan-a')).toMatchObject({ itemCount: 2, eventId: `${BOOT}-5` })
  })

  it('counts the scan as news when the list is as new as the event that made it learn the scan', async () => {
    const t = setUp()
    t.answers.query.set('list', () => ({
      jobs: [
        {
          jobExternalId: 'scan-a',
          rootFolderPath: '/incoming',
          status: 'Completed',
          enqueuedAt: '2026-12-14T09:00:00Z',
          eventId: `${BOOT}-5`,
          origin: other,
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: null,
        },
      ],
      latestEventId: `${BOOT}-5`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))

    t.jobs.applyEvent(event(5, { status: 'Completed', count: 2 }))
    await vi.waitFor(() => expect(t.jobs.jobOf('scan-a')).toBeDefined())

    expect(t.jobs.jobOf('scan-a')!.foundAtOpen).toBe(false)
  })

  it('asks the list once, and no more, when it does not hold the scan the event spoke of', async () => {
    const t = setUp()
    t.answers.query.set('list', () => ({
      jobs: [],
      latestEventId: null,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))

    t.jobs.applyEvent(event(5, { status: 'Completed', count: 2 }))
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(t.queries.map((query) => query.query)).toEqual(['list'])
  })

  it('remembers the job it waited behind once the worker takes it', () => {
    const t = setUp()
    t.jobs.applyEvent(
      queued(0, { blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' } }),
    )

    t.jobs.applyEvent(event(1, { status: 'Processing' }))

    expect(t.jobs.jobOf('scan-a')).toMatchObject({ blockedBy: null, waitedBehind: '/archive' })
  })

  it('knows a scan the list showed when the tab opened until an event changes it', async () => {
    const t = setUp()
    t.answers.query.set('list', () => ({
      jobs: [
        {
          jobExternalId: 'scan-a',
          rootFolderPath: '/incoming',
          status: 'Processing',
          enqueuedAt: '2026-12-14T09:00:00Z',
          eventId: `${BOOT}-4`,
          origin: other,
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: null,
        },
      ],
      latestEventId: `${BOOT}-4`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))
    await t.jobs.resync(() => true)
    expect(t.jobs.jobOf('scan-a')!.foundAtOpen).toBe(true)

    t.jobs.applyEvent(event(5, { status: 'Completed', count: 1 }))

    expect(t.jobs.jobOf('scan-a')!.foundAtOpen).toBe(false)
  })

  it('leaves out a scan of a folder it does not know', () => {
    const t = setUp()

    t.jobs.applyEvent(queued(0, { rootFolderPath: '/removed' }))

    expect(t.jobs.jobs).toHaveLength(0)
  })
})
