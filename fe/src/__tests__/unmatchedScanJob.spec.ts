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

const getUnmatchedResults = vi.hoisted(() => vi.fn())

const signalR = vi.hoisted(() => ({
  isConnected: false,
  scanComplete: new Set<(payload: { jobExternalIds: string[] }) => void>(),
  connected: new Set<() => void>(),
  disconnected: new Set<() => void>(),
}))

vi.mock('@/services/api', () => ({ apiService: { getUnmatchedResults } }))

vi.mock('@/services/signalr', () => ({
  signalRService: {
    get isConnected() {
      return signalR.isConnected
    },
    onUnmatchedScanComplete: (handler: (payload: { jobExternalIds: string[] }) => void) => {
      signalR.scanComplete.add(handler)
      return () => signalR.scanComplete.delete(handler)
    },
    onConnected: (handler: () => void) => {
      signalR.connected.add(handler)
      return () => signalR.connected.delete(handler)
    },
    onDisconnected: (handler: () => void) => {
      signalR.disconnected.add(handler)
      return () => signalR.disconnected.delete(handler)
    },
  },
}))

import { followUnmatchedScanJob } from '@/services/unmatchedScanJob'

const running = { jobExternalId: 'job-1', status: 'Processing', items: [] }
const completed = { jobExternalId: 'job-1', status: 'Completed', items: [] }

function reconnect() {
  signalR.isConnected = true
  for (const handler of [...signalR.connected]) handler()
}

function disconnect() {
  signalR.isConnected = false
  for (const handler of [...signalR.disconnected]) handler()
}

// Lets the check in flight settle
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('following an unmatched scan job', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    getUnmatchedResults.mockReset()
    getUnmatchedResults.mockResolvedValue(running)
    signalR.isConnected = false
    signalR.scanComplete.clear()
    signalR.connected.clear()
    signalR.disconnected.clear()
  })

  afterEach(() => vi.useRealTimers())

  it('asks once when it starts following, then waits for the event while SignalR is connected', async () => {
    signalR.isConnected = true
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(getUnmatchedResults).toHaveBeenCalledTimes(1)
  })

  it('polls while SignalR is disconnected', async () => {
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    await vi.advanceTimersByTimeAsync(5_000)

    expect(getUnmatchedResults).toHaveBeenCalledTimes(3)
  })

  it('asks at once when SignalR reconnects, then stops polling', async () => {
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    reconnect()
    await settle()
    expect(getUnmatchedResults).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(getUnmatchedResults).toHaveBeenCalledTimes(2)
  })

  it('starts polling when SignalR disconnects', async () => {
    signalR.isConnected = true
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    disconnect()
    await vi.advanceTimersByTimeAsync(2_500)

    expect(getUnmatchedResults).toHaveBeenCalledTimes(2)
  })

  it('ends with the results when its own event arrives, not on another job’s', async () => {
    signalR.isConnected = true
    const onEnd = vi.fn()
    followUnmatchedScanJob('job-1', onEnd)
    await settle()
    getUnmatchedResults.mockResolvedValue(completed)

    for (const handler of [...signalR.scanComplete]) handler({ jobExternalIds: ['job-other'] })
    await settle()
    expect(onEnd).not.toHaveBeenCalled()

    for (const handler of [...signalR.scanComplete]) handler({ jobExternalIds: ['job-1'] })
    await settle()
    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ kind: 'completed', response: completed })
  })

  it('ends as lost when the server no longer knows it after a reconnection (a restart)', async () => {
    const onEnd = vi.fn()
    followUnmatchedScanJob('job-1', onEnd)
    await settle()
    getUnmatchedResults.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 }))

    reconnect()
    await settle()

    expect(onEnd).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'failed', reason: 'scan-lost' }),
    )
  })

  it('polls after an error while SignalR is connected, until the server answers', async () => {
    signalR.isConnected = true
    const onEnd = vi.fn()
    followUnmatchedScanJob('job-1', onEnd)
    await settle()
    getUnmatchedResults.mockRejectedValueOnce(
      Object.assign(new Error('Bad gateway'), { status: 502 }),
    )

    // Its end event arrives, but asking for the results fails: no other event will come
    for (const handler of [...signalR.scanComplete]) handler({ jobExternalIds: ['job-1'] })
    await settle()
    expect(onEnd).not.toHaveBeenCalled()
    getUnmatchedResults.mockResolvedValue(completed)
    await vi.advanceTimersByTimeAsync(2_500)

    expect(onEnd).toHaveBeenCalledExactlyOnceWith({ kind: 'completed', response: completed })
  })

  it('stops polling once the server answers again while SignalR is connected', async () => {
    signalR.isConnected = true
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()
    getUnmatchedResults.mockRejectedValueOnce(new Error('Network error'))
    for (const handler of [...signalR.scanComplete]) handler({ jobExternalIds: ['job-other'] })
    for (const handler of [...signalR.connected]) handler()
    await settle()

    await vi.advanceTimersByTimeAsync(2_500)
    const calls = getUnmatchedResults.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)

    expect(getUnmatchedResults).toHaveBeenCalledTimes(calls)
  })

  // A slow answer: the poll interval passing meanwhile adds no request; an end event arriving
  // meanwhile asks once more, as the check in flight may predate the end
  it.each([
    ['a poll tick', () => vi.advanceTimersByTimeAsync(2500), 1],
    [
      'its end event',
      async () => {
        for (const handler of [...signalR.scanComplete]) handler({ jobExternalIds: ['job-1'] })
      },
      2,
    ],
  ])('during a slow check, %s makes as many requests as it needs', async (_, during, requests) => {
    let answer!: (value: unknown) => void
    getUnmatchedResults.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    followUnmatchedScanJob('job-1', vi.fn())

    await during()
    answer(running)
    await settle()
    await settle()

    expect(getUnmatchedResults).toHaveBeenCalledTimes(requests)
  })

  it('leaves no listener and no timer behind once stopped', async () => {
    const stop = followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    stop()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(getUnmatchedResults).toHaveBeenCalledTimes(1)
    expect(signalR.scanComplete.size + signalR.connected.size + signalR.disconnected.size).toBe(0)
  })
})
