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
import {
  RESYNC_MAX_PER_WINDOW,
  RESYNC_MAX_REPEATS,
  RESYNC_MAX_TRIES,
  RESYNC_WINDOW_MS,
} from '@/services/jobEvents/jobEventConstants'
import { JOB_EVENT_OVERFLOW } from '@/services/jobEvents/jobEventTypes'
import { retryDelayMs } from '@/services/jobEvents/jobEventResync'
import { BOOT, TYPE, envelope, eventId, setUpService } from './support/jobEventHarness'

const answerAt = (count: number | null) => async () => ({
  latestEventId: count === null ? null : eventId(count),
  bootTimestamp: BOOT,
  eventReplayLimit: 300,
})

describe('job events: resync', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fetches the state, and the type goes on from the latest event the server named', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.setResync(answerAt(20))

    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    t.push(envelope(21))
    t.push(envelope(22))

    expect(t.service.stateOf(TYPE)!.last).toEqual({ boot: BOOT, count: 22 })
    expect(t.applied.map((event) => event.eventId)).toEqual([eventId(21), eventId(22)])
  })

  it('with no event on the server yet, the next one expected is count 0', async () => {
    const t = setUpService()
    t.setResync(answerAt(null))
    t.service.start()
    await t.settle()

    t.push(envelope(0))

    expect(t.applied).toHaveLength(1)
  })

  it('plays the events held meanwhile: older than the fetched state dropped, newer applied, in order', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let release!: () => void
    t.setResync(
      () =>
        new Promise(
          (resolve) =>
            (release = () =>
              resolve({ latestEventId: eventId(10), bootTimestamp: BOOT, eventReplayLimit: 300 })),
        ),
    )

    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    t.push(envelope(12))
    t.push(envelope(9))
    t.push(envelope(11))
    t.push(envelope(10))
    release()
    await t.settle()

    expect(t.applied.map((event) => event.eventId)).toEqual([eventId(11), eventId(12)])
  })

  it('tries again after a delay that grows each time, up to a cap, then stops and says it is out of sync', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.setResync(async () => {
      throw new Error('list failed')
    })
    t.handler.resync.mockClear()

    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    expect(t.handler.resync).toHaveBeenCalledTimes(1)
    for (let tried = 1; tried < RESYNC_MAX_TRIES; tried++) {
      await vi.advanceTimersByTimeAsync(retryDelayMs(tried) - 1)
      expect(t.handler.resync).toHaveBeenCalledTimes(tried)
      await vi.advanceTimersByTimeAsync(1)
      await t.settle()
      expect(t.handler.resync).toHaveBeenCalledTimes(tried + 1)
    }

    expect(t.service.status.outOfSync).toBe(true)
    expect(t.service.status.trying).toBeNull()
    // No more tries by itself
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(t.handler.resync).toHaveBeenCalledTimes(RESYNC_MAX_TRIES)
  })

  it('grows 2 s, 4 s, 8 s, 16 s, then stays at 30 s', () => {
    expect([1, 2, 3, 4, 5, 6].map(retryDelayMs)).toEqual([
      2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ])
  })

  it('shows its progress while it tries, and clears it when a try succeeds', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let fail = true
    t.setResync(async () => {
      if (fail) throw new Error('list failed')
      return { latestEventId: eventId(30), bootTimestamp: BOOT, eventReplayLimit: 300 }
    })

    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    expect(t.service.status.trying).toMatchObject({ attempt: 1, of: RESYNC_MAX_TRIES })
    expect(t.service.status.trying!.nextTryAt).toBe(Date.now() + retryDelayMs(1))
    fail = false
    await vi.advanceTimersByTimeAsync(retryDelayMs(1))
    await t.settle()

    expect(t.service.status.trying).toBeNull()
    expect(t.service.status.outOfSync).toBe(false)
  })

  it('applies none of the events that come while it is out of sync, and keeps the newest held', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.setResync(async () => {
      throw new Error('list failed')
    })
    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    for (let tried = 1; tried < RESYNC_MAX_TRIES; tried++) {
      await vi.advanceTimersByTimeAsync(retryDelayMs(tried))
      await t.settle()
    }
    expect(t.service.status.outOfSync).toBe(true)

    for (let count = 5; count < 5 + 250; count++) t.push(envelope(count))

    expect(t.applied).toHaveLength(0)
    const held = t.service.stateOf(TYPE)!.held
    expect(held.length).toBe(200)
    expect(held.at(-1)!.eventId).toBe(eventId(5 + 249))
  })

  it('Sync now starts a new series, and a success clears the red message', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let fail = true
    t.setResync(async () => {
      if (fail) throw new Error('list failed')
      return { latestEventId: eventId(30), bootTimestamp: BOOT, eventReplayLimit: 300 }
    })
    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    for (let tried = 1; tried < RESYNC_MAX_TRIES; tried++) {
      await vi.advanceTimersByTimeAsync(retryDelayMs(tried))
      await t.settle()
    }
    expect(t.service.status.outOfSync).toBe(true)
    t.handler.resync.mockClear()
    fail = false

    t.service.syncNow()
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
    expect(t.service.status.outOfSync).toBe(false)
  })

  it('a reconnection starts a new series too when the type is out of sync', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let fail = true
    t.setResync(async () => {
      if (fail) throw new Error('list failed')
      return { latestEventId: eventId(30), bootTimestamp: BOOT, eventReplayLimit: 300 }
    })
    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    for (let tried = 1; tried < RESYNC_MAX_TRIES; tried++) {
      await vi.advanceTimersByTimeAsync(retryDelayMs(tried))
      await t.settle()
    }
    fail = false

    t.source.connect()
    await t.settle()

    expect(t.service.status.outOfSync).toBe(false)
  })

  it('counts resyncs asked for too close to each other as failed tries', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.setResync(answerAt(10))
    t.handler.resync.mockClear()

    // Four restarts in a minute: the first RESYNC_MAX_PER_WINDOW resync, the next is held back
    for (let restart = 1; restart <= RESYNC_MAX_PER_WINDOW + 1; restart++) {
      t.push(envelope(0, {}, BOOT + restart))
      await t.settle()
      await vi.advanceTimersByTimeAsync(100)
      t.service.stateOf(TYPE)!.last = { boot: BOOT + restart, count: 3 }
    }

    expect(t.handler.resync).toHaveBeenCalledTimes(RESYNC_MAX_PER_WINDOW)
    // The one held back goes through its tries with the same delays, fetches nothing, and gives up
    await vi.advanceTimersByTimeAsync(RESYNC_WINDOW_MS)
    await t.settle()
    expect(t.handler.resync).toHaveBeenCalledTimes(RESYNC_MAX_PER_WINDOW)
    expect(t.service.status.outOfSync).toBe(true)
    // Sync now, once the window has room, fetches
    t.service.syncNow()
    await t.settle()
    expect(t.handler.resync).toHaveBeenCalledTimes(RESYNC_MAX_PER_WINDOW + 1)
    expect(t.service.status.outOfSync).toBe(false)
  })

  it('resyncs again when the held events filled up during it', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    const releases: Array<() => void> = []
    t.setResync(
      () =>
        new Promise((resolve) =>
          releases.push(() =>
            resolve({ latestEventId: eventId(10), bootTimestamp: BOOT, eventReplayLimit: 300 }),
          ),
        ),
    )
    t.handler.resync.mockClear()

    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    for (let count = 11; count < 11 + 201; count++) t.push(envelope(count))
    releases[0]!()
    await t.settle()
    releases[1]?.()
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledTimes(2)
  })

  // A resync asked while the series finishes joins it: the series must fetch once more, wherever it is
  it('resyncs again when a store fails to apply a held event while the series plays them', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let release!: () => void
    t.setResync(
      () =>
        new Promise(
          (resolve) =>
            (release = () =>
              resolve({ latestEventId: eventId(10), bootTimestamp: BOOT, eventReplayLimit: 300 })),
        ),
    )
    t.handler.resync.mockClear()
    t.handler.applyEvent.mockImplementationOnce(() => {
      throw new Error('the store failed')
    })

    t.push(envelope(0), JOB_EVENT_OVERFLOW)
    await t.settle()
    t.push(envelope(11))
    t.setResync(answerAt(11))
    release()
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledTimes(2)
  })

  // A store that throws on every event asks for a resync each time: the series must not fetch back to back
  it('does not fetch back to back for ever when a store fails on every event it plays', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.handler.applyEvent.mockImplementation(() => {
      throw new Error('the store failed')
    })
    let count = 10
    t.setResync(async () => {
      count++
      // An event arrives during every fetch: it is held, and the store fails on it when it is played.
      // Past a bound it stops, so a series with no cap ends and fails the count below instead of looping
      if (count <= 10 + RESYNC_MAX_REPEATS + 5) t.push(envelope(count + 1))
      return answerAt(count)()
    })
    t.handler.resync.mockClear()

    t.push(envelope(0), JOB_EVENT_OVERFLOW)
    await t.settle()

    // The first fetch and its repeats, then it waits (no timer has run)
    expect(t.handler.resync).toHaveBeenCalledTimes(RESYNC_MAX_REPEATS + 1)
  })

  it('resyncs again when the held events fill up during the catch-up that ends the series', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let release!: () => void
    t.setResync(
      () =>
        new Promise(
          (resolve) =>
            (release = () =>
              resolve({ latestEventId: eventId(10), bootTimestamp: BOOT, eventReplayLimit: 300 })),
        ),
    )
    let releaseReplay!: () => void
    t.answerQuery(
      'replay',
      () => new Promise((resolve) => (releaseReplay = () => resolve({ events: [envelope(11)] }))),
    )
    t.handler.resync.mockClear()

    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    // A gap after the fetched state: the series asks for a replay
    t.push(envelope(12))
    t.setResync(answerAt(30))
    release()
    await t.settle()
    for (let count = 40; count < 40 + 201; count++) t.push(envelope(count))
    releaseReplay()
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledTimes(2)
  })
})
