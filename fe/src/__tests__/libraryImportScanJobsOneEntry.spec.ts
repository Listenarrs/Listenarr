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
import { describe, expect, it } from 'vitest'
import type { JobEventEnvelope } from '@/services/jobEvents/jobEventTypes'
import { createScanJobs, type FolderRef } from '@/stores/libraryImportScanJobs'

const BOOT = 1_765_700_000_000
const own = { browserId: 'browser-own', sessionId: 'tab-own' }
const other = { browserId: 'browser-other', sessionId: 'tab-x' }
const incoming: FolderRef = { id: 1, name: 'Incoming', path: '/incoming' }

const event = (count: number, jobExternalId: string, payload: Record<string, unknown>) =>
  ({
    jobType: 'UnmatchedScan',
    jobExternalId,
    eventId: `${BOOT}-${count}`,
    triggeredBy: null,
    origin: own,
    lastChangeBy: null,
    payload: { joinedBy: [], acknowledgedBy: null, ...payload },
  }) as JobEventEnvelope

const started = (count: number, id: string) =>
  event(count, id, {
    status: 'Queued',
    rootFolderPath: '/incoming',
    startedAt: '2026-12-14T10:00:00Z',
  })

function setUp(answers: { start?: () => unknown; list?: () => unknown }) {
  sessionStorage.clear()
  return createScanJobs({
    own: () => own,
    folderOfPath: (path) => (path === '/incoming' ? incoming : null),
    folderOfId: (id) => (id === 1 ? incoming : null),
    command: async () => answers.start?.(),
    query: async () => answers.list?.(),
    now: () => Date.parse('2026-12-14T10:30:00Z'),
    newJobId: () => 'new-job',
    storage: sessionStorage,
  })
}

const startAnswer = (extra: Record<string, unknown> = {}) => ({
  jobExternalId: 'new-job',
  outcome: 'started',
  blockedBy: null,
  eventId: `${BOOT}-1`,
  origin: own,
  joinedBy: [],
  acknowledgedBy: null,
  lastChangeBy: own,
  ...extra,
})

// One job, one entry: the cog, the Jobs page and the history list a scan once, whatever order what
// tells of it comes in (the start's answer, the server's events, its list)
describe('one scan, one entry', () => {
  it('lists the scan once when the events come before the start answer, and keeps what they said', async () => {
    const jobs = setUp({
      start: () => {
        jobs.applyEvent(started(0, 'new-job'))
        jobs.applyEvent(event(1, 'new-job', { status: 'Processing' }))
        return startAnswer({ eventId: `${BOOT}-0` })
      },
    })

    await jobs.start(1)

    expect(jobs.jobs).toHaveLength(1)
    expect(jobs.jobs[0]).toMatchObject({ jobExternalId: 'new-job', status: 'running' })
  })

  it('lists the scan once when the start answer comes first, and the events then update that entry', async () => {
    const jobs = setUp({ start: () => startAnswer({ eventId: `${BOOT}-0` }) })
    await jobs.start(1)

    jobs.applyEvent(started(0, 'new-job'))
    jobs.applyEvent(event(1, 'new-job', { status: 'Completed', count: 3 }))

    expect(jobs.jobs).toHaveLength(1)
    expect(jobs.jobs[0]).toMatchObject({ status: 'done', itemCount: 3 })
  })

  it('lists the scan its start joined once, and the end updates that entry', async () => {
    const jobs = setUp({
      start: () =>
        startAnswer({ jobExternalId: 'theirs', outcome: 'joined', origin: other, joinedBy: [own] }),
    })
    await jobs.start(1)

    // The server's events carry who joined, as its answers do
    jobs.applyEvent(event(5, 'theirs', { status: 'Completed', count: 2, joinedBy: [own] }))

    expect(jobs.jobs).toHaveLength(1)
    expect(jobs.jobs[0]).toMatchObject({ jobExternalId: 'theirs', status: 'done', joinedBy: [own] })
  })

  it('lists a fast scan once when its end event and the server list come before the start answer', async () => {
    const jobs = setUp({
      start: () => {
        jobs.applyEvent(event(4, 'new-job', { status: 'Completed', count: 1 }))
        return startAnswer({ eventId: `${BOOT}-2` })
      },
      list: () => ({
        jobs: [
          {
            jobExternalId: 'new-job',
            rootFolderPath: '/incoming',
            status: 'Completed',
            enqueuedAt: '2026-12-14T10:00:00Z',
            itemCount: 1,
            eventId: `${BOOT}-4`,
            origin: own,
            joinedBy: [],
            acknowledgedBy: null,
            lastChangeBy: null,
          },
        ],
        latestEventId: `${BOOT}-4`,
        bootTimestamp: BOOT,
        eventReplayLimit: 300,
      }),
    })

    await jobs.resync(() => true)
    await jobs.start(1)

    expect(jobs.jobs).toHaveLength(1)
    expect(jobs.jobs[0]).toMatchObject({ status: 'done', eventId: `${BOOT}-4` })
  })
})
