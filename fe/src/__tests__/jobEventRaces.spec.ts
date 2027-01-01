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
import { JOB_EVENT_OVERFLOW } from '@/services/jobEvents/jobEventTypes'
import { RESYNC_FIRST_DELAY_MS } from '@/services/jobEvents/jobEventConstants'
import { BOOT, TYPE, envelope, eventId, setUpService } from './support/jobEventHarness'

// What happens when a request, a catch-up or a resync is still on its way as the service changes under
// it: the tab signs out, the server drops events, a resync replaces what a catch-up was fetching

// A resync that answers when the test says so
function heldResync(t: ReturnType<typeof setUpService>, latest: number) {
  const releases: Array<() => void> = []
  t.setResync(
    () =>
      new Promise((resolve) =>
        releases.push(() =>
          resolve({ latestEventId: eventId(latest), bootTimestamp: BOOT, eventReplayLimit: 300 }),
        ),
      ),
  )
  return { release: () => releases.shift()!(), pending: () => releases.length }
}

describe('job events: what a stop leaves behind', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('forgets that the type was out of sync, its busy flag, what it knew and the red message', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.push(envelope(5))
    const state = t.service.stateOf(TYPE)!
    state.outOfSync = true
    state.busy = 'resync'
    t.service.status.outOfSync = true
    t.service.status.trying = { attempt: 2, of: 5, nextTryAt: 1 }
    expect(state.known.size).toBeGreaterThan(0)

    t.service.stop()

    expect(state.outOfSync).toBe(false)
    expect(state.busy).toBeNull()
    expect(state.known.size).toBe(0)
    expect(t.service.status).toEqual({ outOfSync: false, trying: null })
  })

  it('does not let a resync started before the stop write its answer after it', async () => {
    const t = setUpService()
    t.service.start()
    await t.settle()
    const resync = heldResync(t, 9)
    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    expect(resync.pending()).toBe(1)

    t.service.stop()
    resync.release()
    await t.settle()

    expect(t.service.stateOf(TYPE)!.last).toBeNull()
    expect(t.service.stateOf(TYPE)!.busy).toBeNull()
    expect(t.service.status.trying).toBeNull()
  })

  it('does not let a resync waiting for its next try go on after the stop', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.setResync(() => Promise.reject(new Error('down')))
    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    t.handler.resync.mockClear()

    t.service.stop()
    await vi.advanceTimersByTimeAsync(RESYNC_FIRST_DELAY_MS * 10)

    expect(t.handler.resync).not.toHaveBeenCalled()
    expect(t.service.stateOf(TYPE)!.outOfSync).toBe(false)
    expect(t.service.status.outOfSync).toBe(false)
  })

  it('syncs from scratch on the start that follows, whatever a series left running at the stop', async () => {
    const t = setUpService()
    t.service.start()
    await t.settle()
    const resync = heldResync(t, 9)
    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    t.service.stop()
    t.handler.resync.mockClear()

    t.service.start()
    await t.settle()

    // The new start asked for its own fetch: it did not join the series the stop left behind
    expect(t.handler.resync).toHaveBeenCalledOnce()
    resync.release()
    resync.release()
    await t.settle()
    expect(t.service.stateOf(TYPE)!.last).toEqual({ boot: BOOT, count: 9 })
  })

  it('keeps the series of the new start as the one a request joins, when the old one ends after it', async () => {
    const t = setUpService()
    t.service.start()
    await t.settle()
    const resync = heldResync(t, 9)
    t.push(envelope(0, {}, BOOT + 1))
    await t.settle()
    t.service.stop()
    t.handler.resync.mockClear()
    t.service.start()
    await t.settle()

    // The series the stop left ends now; the new one is still fetching when the server drops events
    resync.release()
    await t.settle()
    t.push(envelope(0), JOB_EVENT_OVERFLOW)
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
  })
})

describe('job events: a catch-up and a resync that meet', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // The server dropped events while a replay was on its way: the resync owns the type now, and the replay
  // (older than what it fetches) must neither play over it nor free the type
  it('leaves the type to the resync that started while its replay was on its way', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let answerReplay!: () => void
    t.answerQuery(
      'replay',
      () => new Promise((resolve) => (answerReplay = () => resolve({ events: [envelope(5)] }))),
    )
    const resync = heldResync(t, 9)

    t.service.tabShown()
    await t.settle()
    t.push(envelope(0), JOB_EVENT_OVERFLOW)
    await t.settle()
    expect(t.service.stateOf(TYPE)!.busy).toBe('resync')

    answerReplay()
    await t.settle()

    expect(t.service.stateOf(TYPE)!.busy).toBe('resync')
    expect(t.applied).toHaveLength(0)
    resync.release()
    await t.settle()
    expect(t.service.stateOf(TYPE)!.busy).toBeNull()
    expect(t.service.stateOf(TYPE)!.last).toEqual({ boot: BOOT, count: 9 })
  })

  it('does not resync a second time when the replay that failed was overtaken by a resync', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let failReplay!: () => void
    t.answerQuery(
      'replay',
      () => new Promise((_resolve, reject) => (failReplay = () => reject(new Error('down')))),
    )
    const resync = heldResync(t, 9)

    t.service.tabShown()
    await t.settle()
    t.push(envelope(0), JOB_EVENT_OVERFLOW)
    await t.settle()
    failReplay()
    await t.settle()

    expect(t.service.stateOf(TYPE)!.busy).toBe('resync')
    expect(t.handler.resync).toHaveBeenCalledOnce()
    resync.release()
    await t.settle()
    expect(t.service.stateOf(TYPE)!.busy).toBeNull()
  })

  // The resync answered as of event 2, the tab held 5: events 3 and 4 are missed, and the held 5 is what
  // shows the gap
  it('asks for the events between a resync and the ones held meanwhile, and plays them all', async () => {
    const t = setUpService()
    await t.startSyncedAt(1)
    const resync = heldResync(t, 2)
    t.answerQuery('replay', () => ({ events: [envelope(3), envelope(4)] }))

    t.push(envelope(0), JOB_EVENT_OVERFLOW)
    await t.settle()
    t.push(envelope(5))
    resync.release()
    await t.settle()

    expect(
      t.sentQueries.filter(({ query }) => query === 'replay').map(({ payload }) => payload),
    ).toEqual([{ ranges: [{ after: eventId(2), until: eventId(5) }] }])
    expect(t.applied.map(({ eventId: id }) => id)).toEqual([eventId(3), eventId(4), eventId(5)])
  })
})
