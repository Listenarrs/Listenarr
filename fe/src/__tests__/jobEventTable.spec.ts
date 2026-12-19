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
import { BOOT, TYPE, envelope, eventId, setUpService } from './support/jobEventHarness'

// The event table of the job event service: what a tab does with each event, by its id
describe('job events: the event table', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('applies the next event of its type, in order', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)

    t.push(envelope(5))
    t.push(envelope(6, { jobExternalId: 'scan-b' }))

    expect(t.applied.map((event) => event.eventId)).toEqual([eventId(5), eventId(6)])
    expect(t.service.stateOf(TYPE)!.last).toEqual({ boot: BOOT, count: 6 })
  })

  it('drops a replay: an event it already knows, for the same job', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.push(envelope(5))

    t.push(envelope(5))

    expect(t.applied).toHaveLength(1)
    expect(t.sentQueries).toHaveLength(0)
  })

  it('resyncs the type when a known id comes for another job: an inconsistency of the server', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.push(envelope(5, { jobExternalId: 'scan-a' }))
    t.handler.resync.mockClear()

    t.push(envelope(5, { jobExternalId: 'scan-other' }))
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
    expect(t.log.error).toHaveBeenCalled()
  })

  it('drops an event older than its state: it arrived late', async () => {
    const t = setUpService()
    await t.startSyncedAt(9)

    t.push(envelope(7))

    expect(t.applied).toHaveLength(0)
    expect(t.service.stateOf(TYPE)!.last).toEqual({ boot: BOOT, count: 9 })
    // Nothing is asked and nothing kept: it is no gap
    expect(t.sentQueries).toHaveLength(0)
    expect(t.service.stateOf(TYPE)!.held).toHaveLength(0)
  })

  it('drops an event of an older boot', async () => {
    const t = setUpService()
    await t.startSyncedAt(9)

    t.push(envelope(10, {}, BOOT - 1000))

    expect(t.applied).toHaveLength(0)
  })

  it('resyncs every type when an event comes from a newer boot: the server restarted', async () => {
    const t = setUpService()
    await t.startSyncedAt(9)
    t.handler.resync.mockClear()

    t.push(envelope(0, {}, BOOT + 5_000))
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
    expect(t.applied).toHaveLength(0)
  })

  it('resyncs the type when the server says it dropped events (overflow)', async () => {
    const t = setUpService()
    await t.startSyncedAt(9)
    t.handler.resync.mockClear()

    t.push(envelope(10, { jobExternalId: null, payload: { jobType: TYPE } }), 'JobEventsOverflow')
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('applies a first event of count 0 with nothing applied yet, and resyncs on a first event above it', async () => {
    const first = setUpService()
    first.service.start()
    first.push(envelope(0))
    expect(first.applied).toHaveLength(1)

    const above = setUpService()
    above.service.start()
    await above.settle()
    above.handler.resync.mockClear()
    above.sentQueries.length = 0
    above.service.stateOf(TYPE)!.last = null
    above.answerQuery('latest', () => ({
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
      latestEventIds: { [TYPE]: eventId(8) },
    }))

    above.push(envelope(4))
    await above.settle()

    // It asks for the latest, then resyncs: a replay has no event to start after
    expect(above.sentQueries.map((query) => query.query)).not.toContain('replay')
    expect(above.sentQueries.map((query) => query.query)).toContain('latest')
    expect(above.handler.resync).toHaveBeenCalledOnce()
  })

  it('ignores an event of a type it has no handler for, and an unreadable one', async () => {
    const t = setUpService()
    await t.startSyncedAt(1)

    t.push(envelope(2, { jobType: 'Other' }))
    t.source.push('UnmatchedScanJobChanged', { nothing: true })
    t.source.push('UnmatchedScanJobChanged', 'text')
    t.push(envelope(2, { eventId: 'x-y' }))

    expect(t.applied).toHaveLength(0)
    expect(t.log.warn).toHaveBeenCalled()
  })

  it('resyncs the type when a store throws while applying an event, and logs it', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.handler.applyEvent.mockImplementationOnce(() => {
      throw new Error('store broke')
    })
    t.handler.resync.mockClear()

    t.push(envelope(5))
    await t.settle()

    expect(t.log.error).toHaveBeenCalled()
    expect(t.handler.resync).toHaveBeenCalledOnce()
    // The event the store failed on did not move the type forward
    expect(t.service.stateOf(TYPE)!.last).not.toEqual({ boot: BOOT, count: 5 })
  })
})
