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
import { vi } from 'vitest'
import { createJobEventService } from '@/services/jobEvents/jobEventService'
import { createStubJobEventSource } from '@/services/jobEvents/stubJobEventSource'
import {
  JobEventRequestError,
  type JobCommandBody,
  type JobEventEnvelope,
  type JobQueryBody,
  type JobTypeHandler,
  type ResyncAnswer,
} from '@/services/jobEvents/jobEventTypes'

// What the specs of the job event service share: a service on a stub source and a fake server, with a
// handler that records what it was told. Timers are the fake ones (the spec sets them up)

export const BOOT = 1_765_700_000_000
export const TYPE = 'UnmatchedScan'
export const OWN_BROWSER = 'browser-own'
export const OWN_SESSION = 'session-own'

export function eventId(count: number, boot = BOOT) {
  return `${boot}-${count}`
}

export function envelope(
  count: number,
  overrides: Partial<JobEventEnvelope> = {},
  boot = BOOT,
): JobEventEnvelope {
  return {
    jobType: TYPE,
    jobExternalId: 'scan-a',
    eventId: eventId(count, boot),
    triggeredBy: null,
    origin: null,
    lastChangeBy: null,
    payload: { status: 'Processing' },
    ...overrides,
  }
}

type Answer = (body: JobQueryBody | JobCommandBody) => unknown

export function setUpService() {
  const source = createStubJobEventSource()
  const queries = new Map<string, Answer>()
  const commands = new Map<string, Answer>()
  const sentQueries: JobQueryBody[] = []
  const sentCommands: JobCommandBody[] = []
  let visible = true

  const transport = {
    async query(body: JobQueryBody) {
      sentQueries.push(body)
      const answer = queries.get(body.query)
      if (!answer)
        throw new JobEventRequestError(`no stub for ${body.query}`, 404, { code: 'unknown_query' })
      return answer(body)
    },
    async command(body: JobCommandBody) {
      sentCommands.push(body)
      const answer = commands.get(body.command)
      if (!answer)
        throw new JobEventRequestError(`no stub for ${body.command}`, 404, {
          code: 'unknown_command',
        })
      return answer(body)
    },
  }

  const applied: JobEventEnvelope[] = []
  const localEvents: unknown[] = []
  let resyncAnswer: () => Promise<ResyncAnswer> = async () => ({
    latestEventId: null,
    bootTimestamp: BOOT,
    eventReplayLimit: 300,
  })
  const handler = {
    applyEvent: vi.fn((event: JobEventEnvelope) => {
      applied.push(event)
    }),
    resync: vi.fn(() => resyncAnswer()),
    onLocalEvent: vi.fn((event: unknown) => {
      localEvents.push(event)
    }),
  } satisfies JobTypeHandler

  // The server answers the latest as a fresh boot with no event, unless a test says otherwise
  queries.set('latest', () => ({
    bootTimestamp: BOOT,
    eventReplayLimit: 300,
    latestEventIds: { [TYPE]: null },
  }))

  const log = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const service = createJobEventService({
    source,
    transport,
    browserId: () => OWN_BROWSER,
    sessionId: () => OWN_SESSION,
    isVisible: () => visible,
    now: () => Date.now(),
    log,
  })
  service.registerType(TYPE, handler)

  return {
    service,
    source,
    handler,
    applied,
    localEvents,
    log,
    sentQueries,
    sentCommands,
    answerQuery: (name: string, answer: Answer) => queries.set(name, answer),
    answerCommand: (name: string, answer: Answer) => commands.set(name, answer),
    setResync: (next: () => Promise<ResyncAnswer>) => {
      resyncAnswer = next
    },
    setVisible: (next: boolean) => {
      visible = next
    },
    // The tab is in sync at this event: what a first sync leaves
    syncedAt: (count: number) => {
      service.stateOf(TYPE)!.last = { boot: BOOT, count }
    },
    // Starts the service, lets its first sync finish, forgets what that sent, and leaves the tab in sync
    // at this event
    startSyncedAt: async (count: number) => {
      service.start()
      for (let turn = 0; turn < 20; turn++) await Promise.resolve()
      sentQueries.length = 0
      handler.resync.mockClear()
      handler.applyEvent.mockClear()
      applied.length = 0
      service.stateOf(TYPE)!.last = { boot: BOOT, count }
      // The first sync does not count against the window of the resyncs a spec makes
      service.stateOf(TYPE)!.resyncTimes = []
    },
    push: (event: JobEventEnvelope, name = 'UnmatchedScanJobChanged') => source.push(name, event),
    // Lets the promises the service chains finish, without moving the fake clock
    settle: async () => {
      for (let turn = 0; turn < 20; turn++) await Promise.resolve()
    },
  }
}
