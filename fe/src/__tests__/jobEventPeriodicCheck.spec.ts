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
import { LATEST_CHECK_INTERVAL_MS } from '@/services/jobEvents/jobEventConstants'
import { BOOT, TYPE, envelope, eventId, setUpService } from './support/jobEventHarness'

const latestQueries = (t: ReturnType<typeof setUpService>) =>
  t.sentQueries.filter((query) => query.query === 'latest')

describe('job events: the periodic check of the latest event', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('asks for the latest event of every type every 30 s while the tab is visible', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.answerQuery('latest', () => ({
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
      latestEventIds: { [TYPE]: eventId(4) },
    }))

    await vi.advanceTimersByTimeAsync(LATEST_CHECK_INTERVAL_MS * 2)

    expect(latestQueries(t)).toHaveLength(2)
    expect(t.sentQueries.filter((query) => query.query === 'replay')).toHaveLength(0)
  })

  it('asks nothing while the tab is hidden', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.setVisible(false)

    await vi.advanceTimersByTimeAsync(LATEST_CHECK_INTERVAL_MS * 3)

    expect(latestQueries(t)).toHaveLength(0)
  })

  it('catches up when the server is ahead: a scan whose end event was lost ends in the tab', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.answerQuery('latest', () => ({
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
      latestEventIds: { [TYPE]: eventId(5) },
    }))
    t.answerQuery('replay', () => ({
      events: [envelope(5, { payload: { status: 'Completed' } })],
    }))

    await vi.advanceTimersByTimeAsync(LATEST_CHECK_INTERVAL_MS)

    expect(t.applied.map((event) => event.payload)).toEqual([{ status: 'Completed' }])
  })

  // The first sync asks the latest event itself, then fetches: a second fetch started by the check would
  // only repeat it
  it('leaves a type that is in its first sync to it: no second fetch', async () => {
    const t = setUpService()
    let firstAnswer!: () => void
    let asked = 0
    t.answerQuery('latest', () => {
      asked++
      const answer = {
        bootTimestamp: BOOT,
        eventReplayLimit: 300,
        latestEventIds: { [TYPE]: null },
      }
      return asked === 1 ? new Promise((resolve) => (firstAnswer = () => resolve(answer))) : answer
    })
    t.service.start()
    await t.settle()

    await vi.advanceTimersByTimeAsync(LATEST_CHECK_INTERVAL_MS)

    expect(asked).toBe(2)
    expect(t.handler.resync).not.toHaveBeenCalled()
    firstAnswer()
    await t.settle()
    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('resyncs when the server booted again since', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.answerQuery('latest', () => ({
      bootTimestamp: BOOT + 9_000,
      eventReplayLimit: 300,
      latestEventIds: { [TYPE]: null },
    }))

    await vi.advanceTimersByTimeAsync(LATEST_CHECK_INTERVAL_MS)

    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('takes the replay limit from the answer', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.answerQuery('latest', () => ({
      bootTimestamp: BOOT,
      eventReplayLimit: 5,
      latestEventIds: { [TYPE]: eventId(4) },
    }))
    await vi.advanceTimersByTimeAsync(LATEST_CHECK_INTERVAL_MS)

    // 7 events missed: more than the 5 the server now allows
    t.push(envelope(4 + 8))
    await t.settle()

    expect(t.sentQueries.filter((query) => query.query === 'replay')).toHaveLength(0)
    expect(t.handler.resync).toHaveBeenCalledOnce()
  })

  it('does nothing with an answer that comes after the service was stopped', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    let answer!: () => void
    t.answerQuery(
      'latest',
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({
              bootTimestamp: BOOT + 1,
              eventReplayLimit: 300,
              latestEventIds: { [TYPE]: null },
            })
        }),
    )
    await vi.advanceTimersByTimeAsync(LATEST_CHECK_INTERVAL_MS)

    t.service.stop()
    answer()
    await t.settle()

    expect(t.handler.resync).not.toHaveBeenCalled()
  })
})
