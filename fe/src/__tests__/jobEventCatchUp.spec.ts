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
import { JobEventRequestError } from '@/services/jobEvents/jobEventTypes'
import { REQUEST_RESEND_DELAYS_MS } from '@/services/jobEvents/jobEventConstants'
import { BOOT, TYPE, envelope, eventId, setUpService } from './support/jobEventHarness'

// The time every resend of a request takes
const ALL_RESEND_DELAYS_MS = REQUEST_RESEND_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
const replays = (t: ReturnType<typeof setUpService>) =>
  t.sentQueries.filter((query) => query.query === 'replay')
const countsApplied = (t: ReturnType<typeof setUpService>) =>
  t.applied.map((event) => Number(event.eventId.split('-')[1]))

describe('job events: catching up on missed events', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('asks for the missed events in one query with one range per gap', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    t.answerQuery('replay', () => ({
      events: [envelope(3), envelope(4), envelope(6), envelope(7)],
    }))
    // Events 5 and 8 were held (a catch-up that gave up, a reconnection): 3, 4, 6 and 7 are missed
    t.service.stateOf(TYPE)!.held.push(envelope(8), envelope(5))

    t.service.tabShown()
    await t.settle()

    expect(replays(t)).toHaveLength(1)
    expect(replays(t)[0]!.payload).toEqual({
      ranges: [
        { after: eventId(2), until: eventId(5) },
        { after: eventId(5), until: eventId(8) },
        { after: eventId(8) },
      ],
    })
  })

  // A tab synced while the server had no event of the type holds no id to replay from (the next expected
  // is count 0): the replay would need an id the server cannot read, so it fetches everything instead
  it('resyncs, without asking a replay, when it was synced before the first event of the boot and the server has events now', async () => {
    const t = setUpService()
    await t.startSyncedAt(-1)
    t.answerQuery('latest', () => ({
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
      latestEventIds: { [TYPE]: eventId(2) },
    }))

    t.service.tabShown()
    await t.settle()

    expect(replays(t)).toHaveLength(0)
    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('asks from the one event it holds when a gap shows', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    t.answerQuery('replay', () => ({ events: [envelope(3), envelope(4)] }))

    t.push(envelope(5))
    await t.settle()

    expect(replays(t)[0]!.payload).toEqual({ ranges: [{ after: eventId(2), until: eventId(5) }] })
  })

  it('plays what the replay brought and what was held in id order, dropping duplicates', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    t.answerQuery('replay', () => ({ events: [envelope(3), envelope(4), envelope(5)] }))

    t.push(envelope(6))
    t.push(envelope(5))
    await t.settle()

    expect(countsApplied(t)).toEqual([3, 4, 5, 6])
    expect(t.service.stateOf(TYPE)!.last!.count).toBe(6)
  })

  it('holds the events that arrive while the replay is on its way, and plays them after it', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    let release!: () => void
    t.answerQuery(
      'replay',
      () =>
        new Promise((resolve) => (release = () => resolve({ events: [envelope(3), envelope(4)] }))),
    )

    t.push(envelope(5))
    await t.settle()
    t.push(envelope(6))
    expect(countsApplied(t)).toEqual([])
    release()
    await t.settle()

    expect(countsApplied(t)).toEqual([3, 4, 5, 6])
  })

  it('sends the query again at the resend delays when it gets no answer or a 5xx, then plays the events', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    let tries = 0
    t.answerQuery('replay', () => {
      if (++tries === 1) throw new JobEventRequestError('down', null)
      if (tries === 2) throw new JobEventRequestError('failed', 503)
      return { events: [envelope(3), envelope(4)] }
    })

    t.push(envelope(5))
    await t.settle()
    await vi.advanceTimersByTimeAsync(REQUEST_RESEND_DELAYS_MS[0]! + REQUEST_RESEND_DELAYS_MS[1]!)

    expect(replays(t)).toHaveLength(3)
    expect(countsApplied(t)).toEqual([3, 4, 5])
    expect(t.handler.resync).not.toHaveBeenCalled()
  })

  it('resyncs when the query still fails after its retries', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    t.answerQuery('replay', () => {
      throw new JobEventRequestError('down', null)
    })

    t.push(envelope(5))
    await t.settle()
    await vi.advanceTimersByTimeAsync(
      REQUEST_RESEND_DELAYS_MS.reduce((sum, delay) => sum + delay, 0),
    )
    await t.settle()

    expect(replays(t)).toHaveLength(REQUEST_RESEND_DELAYS_MS.length + 1)
    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it.each([
    ['replay_limit_exceeded', 422],
    ['events_unavailable', 410],
    ['boot_mismatch', 410],
    ['invalid_ranges', 400],
  ])('resyncs at once, with no retry, when the replay is refused (%s)', async (code, status) => {
    const t = setUpService()
    await t.startSyncedAt(2)
    // The state it then fetches has the event the replay could not place
    t.setResync(async () => ({
      latestEventId: eventId(5),
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    }))
    t.answerQuery('replay', () => {
      throw new JobEventRequestError('refused', status, { code })
    })

    t.push(envelope(5))
    // Long enough for every resend: a refusal is final and the replay is not asked again
    await vi.advanceTimersByTimeAsync(ALL_RESEND_DELAYS_MS)
    await t.settle()

    expect(replays(t)).toHaveLength(1)
    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('resyncs without asking when more events are missed than the replay limit', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)

    t.push(envelope(2 + 300 + 2))
    await t.settle()

    expect(replays(t)).toHaveLength(0)
    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('resyncs when a gap is left after the replay', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    // The server sends 3 but not 4
    t.answerQuery('replay', () => ({ events: [envelope(3)] }))

    t.push(envelope(5))
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('resyncs when the held events fill up during a catch-up', async () => {
    const t = setUpService()
    await t.startSyncedAt(2)
    t.answerQuery('replay', () => new Promise(() => undefined))

    t.push(envelope(4))
    await t.settle()
    for (let count = 5; count <= 5 + 200; count++) t.push(envelope(count))
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalled()
  })

  it('catches up with one open range after its last event when the connection comes back', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.answerQuery('replay', () => ({ events: [envelope(5), envelope(6)] }))

    t.source.connect()
    await t.settle()

    expect(replays(t)[0]!.payload).toEqual({ ranges: [{ after: eventId(4) }] })
    expect(countsApplied(t)).toEqual([5, 6])
  })

  it('catches up the same way when the tab is shown again', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.answerQuery('replay', () => ({ events: [envelope(5)] }))

    t.service.tabShown()
    await t.settle()

    expect(replays(t)[0]!.payload).toEqual({ ranges: [{ after: eventId(4) }] })
    expect(countsApplied(t)).toEqual([5])
  })

  it('resyncs when the server says the open range is from another boot', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.answerQuery('replay', () => {
      throw new JobEventRequestError('gone', 410, { code: 'boot_mismatch' })
    })

    t.source.connect()
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
    expect(BOOT).toBeGreaterThan(0)
  })
})
