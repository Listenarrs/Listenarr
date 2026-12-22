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

  it('tells its types to forget what they hold when it stops', async () => {
    const t = setUpService()
    await t.startSyncedAt(4)

    t.service.stop()

    expect(t.handler.onStop).toHaveBeenCalledOnce()
  })

  it('tells a resync whether a stop overtook it, so the stores write nothing for it', async () => {
    const t = setUpService()
    let isCurrent: () => boolean = () => false
    let release: () => void = () => undefined
    t.setResync(async (current) => {
      isCurrent = current
      await new Promise<void>((resolve) => (release = resolve))
      return { latestEventId: null, bootTimestamp: BOOT, eventReplayLimit: 300 }
    })
    t.service.start()
    await t.settle()
    expect(isCurrent()).toBe(true)

    t.service.stop()
    release()
    await t.settle()

    expect(isCurrent()).toBe(false)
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

  // A hidden tab may miss events (the browser throttles it): shown again, it catches up at once, not at
  // the next periodic check
  describe('a tab shown again', () => {
    const showTab = (t: ReturnType<typeof setUpService>) => {
      t.setVisible(true)
      document.dispatchEvent(new Event('visibilitychange'))
    }

    it('catches up on the events it missed when it becomes visible', async () => {
      const t = setUpService()
      await t.startSyncedAt(4)
      t.answerQuery('replay', () => ({ events: [envelope(5)] }))

      showTab(t)
      await t.settle()

      expect(t.sentQueries.filter(({ query }) => query === 'replay')).toHaveLength(1)
      expect(t.applied.map(({ eventId }) => eventId)).toEqual([`${BOOT}-5`])
    })

    it('does nothing when the tab becomes hidden', async () => {
      const t = setUpService()
      await t.startSyncedAt(4)

      t.setVisible(false)
      document.dispatchEvent(new Event('visibilitychange'))
      await t.settle()

      expect(t.sentQueries).toHaveLength(0)
    })

    it('stops listening once the service is stopped', async () => {
      const t = setUpService()
      await t.startSyncedAt(4)
      t.service.stop()
      t.sentQueries.length = 0

      showTab(t)
      await t.settle()

      expect(t.sentQueries).toHaveLength(0)
    })
  })
})
