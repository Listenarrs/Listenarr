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
import { REQUEST_RESEND_DELAYS_MS, RESYNC_MAX_TRIES } from '@/services/jobEvents/jobEventConstants'
import { JOB_EVENT_OVERFLOW } from '@/services/jobEvents/jobEventTypes'
import { retryDelayMs } from '@/services/jobEvents/jobEventResync'
import { JobEventRequestError } from '@/services/jobEvents/jobEventTypes'
import { BOOT, TYPE, envelope, eventId, setUpService } from './support/jobEventHarness'

// The resync's catch-up of the events held meanwhile must never wait on a resync of its own type: that
// resync is the series it runs in. When it needs one, the series makes one more try, which counts as a
// failed one

const ALL_RESEND_DELAYS_MS = REQUEST_RESEND_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
// Longer than every delay a series waits through, whatever the path took before it
const LONGEST_SERIES_MS = 10 * (retryDelayMs(RESYNC_MAX_TRIES) + ALL_RESEND_DELAYS_MS)

type Service = ReturnType<typeof setUpService>

interface Path {
  name: string
  // What the server answers at each resync try
  latest: (attempt: number) => number | null
  replayLimit: number
  held: number
  // How the replay goes, when the catch-up asks for one
  replay?: (t: Service) => void
  // The try at which the held event is no longer cut off from the state (the one that recovers)
  recoversAt: number
  // Whether the same failure comes at every try: a replay that returned a gap already took the held event
  // out, so the next try has nothing left to place
  persists: boolean
  // Time the catch-up itself takes before it gives up (resends of a failing replay)
  catchUpMs: number
}

const refused = (t: Service) =>
  t.answerQuery('replay', () => {
    throw new JobEventRequestError('refused', 410, { code: 'events_unavailable' })
  })

const PATHS: Path[] = [
  {
    name: 'no event applied yet in the boot',
    latest: (attempt) => (attempt < 2 ? null : 3),
    replayLimit: 300,
    held: 3,
    recoversAt: 2,
    persists: true,
    catchUpMs: 0,
  },
  {
    name: 'more events missed than the replay limit',
    latest: (attempt) => (attempt < 2 ? 10 : 20),
    replayLimit: 5,
    held: 20,
    recoversAt: 2,
    persists: true,
    catchUpMs: 0,
  },
  {
    name: 'the replay refused',
    latest: (attempt) => (attempt < 2 ? 10 : 14),
    replayLimit: 300,
    held: 14,
    replay: refused,
    recoversAt: 2,
    persists: true,
    catchUpMs: 0,
  },
  {
    name: 'the replay failing',
    latest: (attempt) => (attempt < 2 ? 10 : 14),
    replayLimit: 300,
    held: 14,
    replay: (t) =>
      t.answerQuery('replay', () => {
        throw new JobEventRequestError('down', null)
      }),
    recoversAt: 2,
    persists: true,
    catchUpMs: ALL_RESEND_DELAYS_MS,
  },
  {
    name: 'a gap left after the replay',
    latest: (attempt) => (attempt < 2 ? 10 : 14),
    replayLimit: 300,
    held: 14,
    replay: (t) => t.answerQuery('replay', () => ({ events: [envelope(11)] })),
    recoversAt: 2,
    persists: false,
    catchUpMs: 0,
  },
]

// A series that is on its way when the event comes: the server's answer is held until the test lets it go
async function startSeriesWithHeldEvent(t: Service, path: Path, recovers: boolean) {
  await t.startSyncedAt(2)
  let attempt = 0
  t.setResync(async () => {
    attempt++
    const reached = recovers ? path.latest(attempt) : path.latest(1)
    return {
      latestEventId: reached === null ? null : eventId(reached),
      bootTimestamp: BOOT,
      eventReplayLimit: path.replayLimit,
    }
  })
  // The server has the event the tab holds (a catch-up with no id to replay from asks it)
  t.answerQuery('latest', () => ({
    bootTimestamp: BOOT,
    eventReplayLimit: path.replayLimit,
    latestEventIds: { [TYPE]: eventId(path.held) },
  }))
  path.replay?.(t)
  t.source.push(JOB_EVENT_OVERFLOW, envelope(0))
  t.push(envelope(path.held))
  await t.settle()
}

describe('job events: a resync whose catch-up needs another resync', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it.each(PATHS)(
    'loops again instead of waiting on itself ($name), and ends in sync with the state it fetched',
    async (path) => {
      const t = setUpService()
      await startSeriesWithHeldEvent(t, path, true)
      expect(t.handler.resync).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(path.catchUpMs + retryDelayMs(1))
      await t.settle()

      expect(t.handler.resync).toHaveBeenCalledTimes(path.recoversAt)
      // The state it fetched covers the event the catch-up could not place
      expect(t.service.stateOf(TYPE)!.last).toEqual({ boot: BOOT, count: path.held })
      expect(t.service.status.outOfSync).toBe(false)
      expect(t.service.status.trying).toBeNull()
    },
  )

  it.each(PATHS.filter((path) => path.persists))(
    'ends out of sync with the banner after the last try ($name)',
    async (path) => {
      const t = setUpService()
      await startSeriesWithHeldEvent(t, path, false)

      await vi.advanceTimersByTimeAsync(LONGEST_SERIES_MS)
      await t.settle()

      expect(t.handler.resync).toHaveBeenCalledTimes(RESYNC_MAX_TRIES)
      expect(t.service.status.outOfSync).toBe(true)
      expect(t.service.status.trying).toBeNull()
    },
  )

  it('counts the catch-up that needs a resync as a failed try: the progress is shown while it waits', async () => {
    const t = setUpService()
    await startSeriesWithHeldEvent(t, PATHS[2]!, false)

    expect(t.service.status.trying).toMatchObject({ attempt: 1, of: RESYNC_MAX_TRIES })
    expect(t.service.status.trying!.nextTryAt).toBe(Date.now() + retryDelayMs(1))
  })

  it('holds the events that come while it waits for the next try, and asks nothing for them', async () => {
    const t = setUpService()
    await startSeriesWithHeldEvent(t, PATHS[2]!, false)
    expect(t.sentQueries.filter((query) => query.query === 'replay')).toHaveLength(1)

    t.push(envelope(16))
    await t.settle()

    expect(t.sentQueries.filter((query) => query.query === 'replay')).toHaveLength(1)
    expect(t.applied).toEqual([])
  })

  it('does nothing more when the tab is stopped while its catch-up is on its way', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    t.setResync(async () => ({
      latestEventId: eventId(10),
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))
    let refuse!: () => void
    t.answerQuery(
      'replay',
      () =>
        new Promise((_resolve, reject) => {
          refuse = () =>
            reject(new JobEventRequestError('refused', 410, { code: 'events_unavailable' }))
        }),
    )
    t.source.push(JOB_EVENT_OVERFLOW, envelope(0))
    t.push(envelope(14))
    await t.settle()
    expect(refuse).toBeDefined()

    t.service.stop()
    refuse()
    await vi.advanceTimersByTimeAsync(LONGEST_SERIES_MS)

    expect(t.handler.resync).toHaveBeenCalledTimes(1)
    expect(t.service.stateOf(TYPE)!.busy).toBeNull()
  })

  it('is recovered by Sync now once it ended out of sync', async () => {
    const t = setUpService()
    await startSeriesWithHeldEvent(t, PATHS[2]!, false)
    await vi.advanceTimersByTimeAsync(LONGEST_SERIES_MS)
    await t.settle()
    expect(t.service.status.outOfSync).toBe(true)
    // The server has the state by now
    t.setResync(async () => ({
      latestEventId: eventId(14),
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))

    t.service.syncNow()
    await t.settle()

    expect(t.service.status.outOfSync).toBe(false)
    expect(t.service.stateOf(TYPE)!.last).toEqual({ boot: BOOT, count: 14 })
  })
})
