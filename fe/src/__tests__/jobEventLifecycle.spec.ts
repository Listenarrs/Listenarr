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
import { BOOT, TYPE, envelope, setUpService } from './support/jobEventHarness'

describe('job events: starting and stopping the service', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('listens to the source once, however many times it is started', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)

    t.service.start()
    t.push(envelope(5))

    expect(t.applied).toHaveLength(1)
  })

  it('hears nothing once it is stopped', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)

    t.service.stop()
    t.push(envelope(5))

    expect(t.applied).toHaveLength(0)
  })

  it('fetches everything again when it is started after a stop: what happened meanwhile is not known', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)
    t.service.stop()
    t.handler.resync.mockClear()

    t.service.start()
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
    expect(BOOT).toBeGreaterThan(0)
    expect(t.service.stateOf(TYPE)!.last).not.toEqual({ boot: BOOT, count: 4 })
  })

  // The hub connects while the first sync still waits for the latest: a second first sync would fetch the
  // state again, and the events between the two fetches would be absorbed in it, told to no store
  it('syncs for the first time once, whenever the connection answers meanwhile', async () => {
    const t = setUpService()
    let answerLatest!: () => void
    t.answerQuery(
      'latest',
      () =>
        new Promise((resolve) => {
          answerLatest = () =>
            resolve({
              bootTimestamp: BOOT,
              eventReplayLimit: 300,
              latestEventIds: { [TYPE]: null },
            })
        }),
    )

    t.service.start()
    t.source.connect()
    answerLatest()
    await t.settle()

    expect(t.handler.resync).toHaveBeenCalledOnce()
    expect(t.sentQueries.filter(({ query }) => query === 'latest')).toHaveLength(1)
  })
})
