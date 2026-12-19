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
import type { JobEventEnvelope } from '@/services/jobEvents/jobEventTypes'
import {
  createScanJobs,
  ScanStartRefused,
  type FolderRef,
  type ScanJobChange,
} from '@/stores/libraryImportScanJobs'

const BOOT = 1_765_700_000_000
const own = { browserId: 'browser-own', sessionId: 'tab-own' }
const ownOtherTab = { browserId: 'browser-own', sessionId: 'tab-other' }
const other = { browserId: 'browser-other', sessionId: 'tab-x' }

const incoming: FolderRef = { id: 1, name: 'Incoming', path: '/incoming' }
const archive: FolderRef = { id: 2, name: 'Archive', path: '/archive' }

function event(
  count: number,
  payload: Record<string, unknown>,
  overrides: Partial<JobEventEnvelope> = {},
) {
  return {
    jobType: 'UnmatchedScan',
    jobExternalId: 'scan-a',
    eventId: `${BOOT}-${count}`,
    triggeredBy: null,
    origin: own,
    lastChangeBy: null,
    payload: { joinedBy: [], acknowledgedBy: null, ...payload },
    ...overrides,
  } as JobEventEnvelope
}

const queued = (
  count = 0,
  extra: Record<string, unknown> = {},
  overrides: Partial<JobEventEnvelope> = {},
) =>
  event(
    count,
    {
      status: 'Queued',
      rootFolderPath: '/incoming',
      startedAt: '2026-12-14T10:00:00Z',
      ...extra,
    },
    overrides,
  )

function setUp() {
  const commands: Array<{ command: string; payload: unknown }> = []
  const queries: Array<{ query: string; payload: unknown }> = []
  const answers = {
    command: new Map<string, (payload: unknown) => unknown>(),
    query: new Map<string, (payload: unknown) => unknown>(),
  }
  let ids = 0
  const jobs = createScanJobs({
    own: () => own,
    folderOfPath: (path) => [incoming, archive].find((folder) => folder.path === path) ?? null,
    folderOfId: (id) => [incoming, archive].find((folder) => folder.id === id) ?? null,
    command: async (command, payload) => {
      commands.push({ command, payload })
      const answer = answers.command.get(command)
      if (!answer) throw new Error(`no answer for ${command}`)
      return answer(payload)
    },
    query: async (query, payload) => {
      queries.push({ query, payload })
      const answer = answers.query.get(query)
      if (!answer) throw new Error(`no answer for ${query}`)
      return answer(payload)
    },
    now: () => Date.parse('2026-12-14T10:30:00Z'),
    newJobId: () => `new-job-${++ids}`,
    storage: sessionStorage,
  })
  const changes: ScanJobChange[] = []
  jobs.onChange((change) => changes.push({ ...change, job: { ...change.job } }))
  return { jobs, commands, queries, answers, changes }
}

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
    await t.jobs.resync()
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

const listed = (id: string, extra: Record<string, unknown> = {}) => ({
  jobExternalId: id,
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
  ...extra,
})

const listAnswer = (jobs: unknown[], latestEventId: string | null = `${BOOT}-9`) => ({
  jobs,
  latestEventId,
  bootTimestamp: BOOT,
  eventReplayLimit: 300,
})

describe('the scans of a tab, fetched from scratch', () => {
  beforeEach(() => sessionStorage.clear())

  it('replaces what it has with the server list, and reports where the server events stand', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'gone' }))
    t.answers.query.set('list', () => listAnswer([listed('scan-a')]))

    const answer = await t.jobs.resync()

    expect(answer).toEqual({
      latestEventId: `${BOOT}-9`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['scan-a'])
    expect(t.jobs.jobOf('scan-a')).toMatchObject({
      status: 'done',
      rootFolderId: 1,
      itemCount: 2,
      origin: other,
      eventId: `${BOOT}-4`,
    })
  })

  it('does not apply an event the list already holds, and applies a newer one', async () => {
    const t = setUp()
    t.answers.query.set('list', () => listAnswer([listed('scan-a', { status: 'Processing' })]))
    await t.jobs.resync()

    t.jobs.applyEvent(event(3, { status: 'Failed', error: 'x' }))
    expect(t.jobs.jobOf('scan-a')!.status).toBe('running')

    t.jobs.applyEvent(event(6, { status: 'Completed', count: 1 }))
    expect(t.jobs.jobOf('scan-a')!.status).toBe('done')
  })

  it('keeps the cancel this tab has on its way over a resync', async () => {
    const t = setUp()
    t.answers.query.set('list', () => listAnswer([listed('scan-a', { status: 'Processing' })]))
    await t.jobs.resync()
    t.jobs.jobOf('scan-a')!.canceling = true

    await t.jobs.resync()

    expect(t.jobs.jobOf('scan-a')!.canceling).toBe(true)
  })

  it('keeps in its history the scans it saw end, after the server dropped them, and across a reload', async () => {
    const first = setUp()
    first.jobs.applyEvent(queued(0))
    first.jobs.applyEvent(event(1, { status: 'Completed', count: 3 }))
    first.answers.query.set('list', () => listAnswer([]))

    await first.jobs.resync()
    expect(first.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['scan-a'])

    // The same tab, reloaded: its session storage is still there
    const reloaded = setUp()
    reloaded.answers.query.set('list', () => listAnswer([]))
    await reloaded.jobs.resync()
    // The server dropped it (a restart, an expiry): its results are gone, and the history says so
    expect(reloaded.jobs.jobOf('scan-a')).toMatchObject({ status: 'expired', itemCount: 3 })
  })

  it('keeps a failed or canceled scan it saw end as it ended, though the server dropped it', async () => {
    const first = setUp()
    first.jobs.applyEvent(queued(0, {}, { jobExternalId: 'failed-one' }))
    first.jobs.applyEvent(
      event(
        1,
        { status: 'Failed', error: 'x', errorReason: 'scan-failed' },
        { jobExternalId: 'failed-one' },
      ),
    )
    first.jobs.applyEvent(queued(2, {}, { jobExternalId: 'canceled-one' }))
    first.jobs.applyEvent(
      event(3, { status: 'Canceled', canceled: true }, { jobExternalId: 'canceled-one' }),
    )
    first.answers.query.set('list', () => listAnswer([]))

    await first.jobs.resync()

    expect(first.jobs.jobOf('failed-one')!.status).toBe('failed')
    expect(first.jobs.jobOf('canceled-one')!.status).toBe('canceled')
  })

  it('keeps the ten newest scans it saw end, no more', async () => {
    const t = setUp()
    for (let index = 0; index < 12; index++) {
      const id = `ended-${index}`
      t.jobs.applyEvent(
        queued(
          index * 2,
          { startedAt: `2026-12-14T10:${String(index).padStart(2, '0')}:00Z` },
          { jobExternalId: id },
        ),
      )
      t.jobs.applyEvent(
        event(index * 2 + 1, { status: 'Completed', count: 1 }, { jobExternalId: id }),
      )
    }
    t.answers.query.set('list', () => listAnswer([]))

    await t.jobs.resync()

    expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(
      Array.from({ length: 10 }, (_, index) => `ended-${11 - index}`),
    )
  })

  it('does not keep the scans of a tab the server still lists, nor one it never saw end', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.answers.query.set('list', () => listAnswer([]))

    await t.jobs.resync()

    // It was running when the tab saw it, and the server no longer has it: nothing to show
    expect(t.jobs.jobs).toHaveLength(0)
  })
})

const startAnswer = (extra: Record<string, unknown> = {}) => ({
  jobExternalId: 'new-job-1',
  outcome: 'started',
  blockedBy: null,
  eventId: `${BOOT}-7`,
  origin: own,
  joinedBy: [],
  acknowledgedBy: null,
  lastChangeBy: own,
  ...extra,
})

function refusal(status: number, code: string, details?: unknown) {
  return Object.assign(new Error(code), { status, code, body: { code, details } })
}

describe('the commands of a tab', () => {
  beforeEach(() => sessionStorage.clear())

  describe('start', () => {
    it('sends the folder and a new scan id, and has the scan running from the answer', async () => {
      const t = setUp()
      t.answers.command.set('start', () => startAnswer())

      const started = await t.jobs.start(1)

      expect(t.commands).toEqual([
        { command: 'start', payload: { rootFolderId: 1, jobExternalId: 'new-job-1' } },
      ])
      expect(started).toMatchObject({ outcome: 'started', job: { jobExternalId: 'new-job-1' } })
      expect(t.jobs.jobOf('new-job-1')).toMatchObject({
        status: 'running',
        rootFolderId: 1,
        origin: own,
        eventId: `${BOOT}-7`,
        lastChangeOwn: true,
      })
    })

    it('sends the scan id the page made when it is given one, to know the scan while it starts', async () => {
      const t = setUp()
      t.answers.command.set('start', () => startAnswer({ jobExternalId: 'made-by-page' }))

      await t.jobs.start(1, 'made-by-page')

      expect(t.commands).toEqual([
        { command: 'start', payload: { rootFolderId: 1, jobExternalId: 'made-by-page' } },
      ])
    })

    it('waits behind the job ahead of it when the server queued the scan', async () => {
      const t = setUp()
      t.answers.command.set('start', () =>
        startAnswer({
          outcome: 'queued',
          blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' },
        }),
      )

      await t.jobs.start(1)

      expect(t.jobs.jobOf('new-job-1')).toMatchObject({
        status: 'queued',
        blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' },
      })
    })

    it('follows the scan of its folder that its start joined, which has another id', async () => {
      const t = setUp()
      t.answers.command.set('start', () =>
        startAnswer({
          jobExternalId: 'their-scan',
          outcome: 'joined',
          origin: other,
          joinedBy: [own],
        }),
      )

      const joined = await t.jobs.start(1)

      expect(joined).toMatchObject({ outcome: 'joined', job: { jobExternalId: 'their-scan' } })
      expect(t.jobs.jobOf('new-job-1')).toBeUndefined()
      expect(t.jobs.jobOf('their-scan')).toMatchObject({ origin: other, joinedBy: [own] })
    })

    it('adds this browser to the scan it joined that the tab already knew from the server', async () => {
      const t = setUp()
      t.jobs.applyEvent(
        queued(3, { status: 'Processing' }, { jobExternalId: 'their-scan', origin: other }),
      )
      t.answers.command.set('start', () =>
        startAnswer({
          jobExternalId: 'their-scan',
          outcome: 'joined',
          eventId: `${BOOT}-4`,
          origin: other,
          joinedBy: [own],
        }),
      )

      await t.jobs.start(1)

      expect(t.jobs.jobOf('their-scan')).toMatchObject({ joinedBy: [own], eventId: `${BOOT}-4` })
    })

    it('lists the scan it learnt last first, when two started at the same moment', () => {
      const t = setUp()

      t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'first' }))
      t.jobs.applyEvent(queued(1, {}, { jobExternalId: 'second' }))

      expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['second', 'first'])
    })

    it('keeps the newer state an event gave the scan before the answer came', async () => {
      const t = setUp()
      t.answers.command.set('start', () => {
        // The server's events beat the answer to the page
        t.jobs.applyEvent(queued(8, {}, { jobExternalId: 'new-job-1', origin: own }))
        t.jobs.applyEvent(
          event(9, { status: 'Completed', count: 4 }, { jobExternalId: 'new-job-1' }),
        )
        return startAnswer({ eventId: `${BOOT}-7` })
      })

      await t.jobs.start(1)

      expect(t.jobs.jobOf('new-job-1')).toMatchObject({ status: 'done', eventId: `${BOOT}-9` })
    })

    it.each([
      [404, 'root_folder_not_found'],
      [409, 'root_folder_scan_unavailable'],
      [409, 'job_id_conflict'],
      [409, 'job_ended'],
    ])(
      'is refused with the code of the server (%s %s), and makes no scan',
      async (status, code) => {
        const t = setUp()
        t.answers.command.set('start', () => {
          throw refusal(status, code)
        })

        await expect(t.jobs.start(1)).rejects.toBeInstanceOf(ScanStartRefused)
        await expect(t.jobs.start(1)).rejects.toMatchObject({ code })
        expect(t.jobs.jobs).toHaveLength(0)
      },
    )

    it('does not ask the server for a folder the page does not have', async () => {
      const t = setUp()

      await expect(t.jobs.start(99)).rejects.toMatchObject({ code: 'root_folder_not_found' })
      expect(t.commands).toHaveLength(0)
    })

    it('does not make a scan out of a failure that is no refusal', async () => {
      const t = setUp()
      t.answers.command.set('start', () => {
        throw new Error('network down')
      })

      await expect(t.jobs.start(1)).rejects.toThrow('network down')
      expect(t.jobs.jobs).toHaveLength(0)
    })
  })

  describe('cancel', () => {
    async function runningScan() {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(event(1, { status: 'Processing' }))
      return t
    }

    it('says it is canceling at once, and the server answer ends it', async () => {
      const t = await runningScan()
      let seenWhileSending = false
      t.answers.command.set('cancel', () => {
        seenWhileSending = t.jobs.jobOf('scan-a')!.canceling
        return {
          jobExternalId: 'scan-a',
          status: 'Canceled',
          eventId: `${BOOT}-2`,
          origin: own,
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: own,
        }
      })

      await t.jobs.cancel('scan-a')

      expect(seenWhileSending).toBe(true)
      expect(t.commands).toEqual([{ command: 'cancel', payload: { jobExternalId: 'scan-a' } }])
      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'canceled', canceling: false })
    })

    it('is no longer canceling when the cancel could not be sent, and says why', async () => {
      const t = await runningScan()
      t.answers.command.set('cancel', () => {
        throw new Error('network down')
      })

      await expect(t.jobs.cancel('scan-a')).rejects.toThrow('network down')
      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'running', canceling: false })
    })

    it('leaves a scan the server answers is already over as the server says', async () => {
      const t = await runningScan()
      t.answers.command.set('cancel', () => ({
        jobExternalId: 'scan-a',
        status: 'Completed',
        eventId: `${BOOT}-2`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: null,
        lastChangeBy: null,
      }))

      await t.jobs.cancel('scan-a')

      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'done', canceling: false })
    })
  })

  describe('queue my scan', () => {
    it('sends the answer, and records who answered', async () => {
      const t = setUp()
      t.jobs.applyEvent(
        queued(0, { blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' } }),
      )
      t.answers.command.set('acknowledge', () => ({
        jobExternalId: 'scan-a',
        status: 'Queued',
        acknowledgement: 'recorded',
        eventId: `${BOOT}-1`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: own,
        lastChangeBy: own,
      }))

      await t.jobs.acknowledge('scan-a')

      expect(t.commands).toEqual([{ command: 'acknowledge', payload: { jobExternalId: 'scan-a' } }])
      expect(t.jobs.jobOf('scan-a')).toMatchObject({ acknowledgedBy: own, status: 'queued' })
    })
  })

  describe('what a scan waited behind, once the user answered', () => {
    const behind = { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' }

    it('is kept from the answer to Queue my scan, for the Jobs page to say what it waited for', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0, { blockedBy: behind }))
      t.answers.command.set('acknowledge', () => ({
        jobExternalId: 'scan-a',
        status: 'Queued',
        eventId: `${BOOT}-1`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: own,
        lastChangeBy: own,
      }))

      await t.jobs.acknowledge('scan-a')

      expect(t.jobs.jobOf('scan-a')!.waitedBehind).toBe('/archive')
    })

    it('is kept from the event that says another tab answered', () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0, { blockedBy: behind }))

      t.jobs.applyEvent(
        event(1, { status: 'Queued', blockedBy: behind, acknowledgedBy: ownOtherTab }),
      )

      expect(t.jobs.jobOf('scan-a')!.waitedBehind).toBe('/archive')
    })

    it('is not set while nobody answered and the scan stays queued', () => {
      const t = setUp()

      t.jobs.applyEvent(queued(0, { blockedBy: behind }))

      expect(t.jobs.jobOf('scan-a')!.waitedBehind).toBeNull()
    })
  })

  describe('fail', () => {
    it('reports a scan the page gave up on, with its reason, and has it failed', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.answers.command.set('fail', () => ({
        jobExternalId: 'scan-a',
        status: 'Failed',
        eventId: `${BOOT}-1`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: null,
        lastChangeBy: own,
      }))

      await t.jobs.fail('scan-a', 'start-unanswered')

      expect(t.commands).toEqual([
        { command: 'fail', payload: { jobExternalId: 'scan-a', reason: 'start-unanswered' } },
      ])
      expect(t.jobs.jobOf('scan-a')).toMatchObject({
        status: 'failed',
        errorReason: 'start-unanswered',
      })
    })
  })
})
