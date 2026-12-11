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

const getUnmatchedScanStatus = vi.hoisted(() => vi.fn())
const getUnmatchedResults = vi.hoisted(() => vi.fn())

const signalR = vi.hoisted(() => ({
  isConnected: false,
  scanComplete: new Set<(payload: { jobExternalId: string }) => void>(),
  connected: new Set<() => void>(),
  disconnected: new Set<() => void>(),
}))

vi.mock('@/services/api', () => ({
  apiService: { getUnmatchedScanStatus, getUnmatchedResults },
}))

vi.mock('@/services/signalr', () => ({
  signalRService: {
    get isConnected() {
      return signalR.isConnected
    },
    onUnmatchedScanComplete: (handler: (payload: { jobExternalId: string }) => void) => {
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

const status = (serverStatus: string, extra = {}) => ({
  jobExternalId: 'job-1',
  status: serverStatus,
  ...extra,
})
const results = { jobExternalId: 'job-1', status: 'Completed', items: [] }
const notFound = () => Object.assign(new Error('Not found'), { status: 404 })

function reconnect() {
  signalR.isConnected = true
  for (const handler of [...signalR.connected]) handler()
}

// Lets the check in flight settle
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('following an unmatched scan job', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    getUnmatchedScanStatus.mockReset()
    getUnmatchedScanStatus.mockResolvedValue(status('Processing'))
    getUnmatchedResults.mockReset()
    getUnmatchedResults.mockResolvedValue(results)
    signalR.isConnected = false
    signalR.scanComplete.clear()
    signalR.connected.clear()
    signalR.disconnected.clear()
  })

  afterEach(() => vi.useRealTimers())

  it('asks the status at once when it starts following', async () => {
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    expect(getUnmatchedScanStatus).toHaveBeenCalledExactlyOnceWith('job-1')
    expect(getUnmatchedResults).not.toHaveBeenCalled()
  })

  // SignalR may be connected and still miss an event: the page asks anyway
  it.each([
    ['disconnected', false],
    ['connected', true],
  ])('polls the status every 5 seconds while SignalR is %s', async (_, connected) => {
    signalR.isConnected = connected
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(4)
  })

  it('asks at once when its own end event arrives, not on another job’s', async () => {
    signalR.isConnected = true
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    for (const handler of [...signalR.scanComplete]) handler({ jobExternalId: 'job-other' })
    await settle()
    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(1)

    for (const handler of [...signalR.scanComplete]) handler({ jobExternalId: 'job-1' })
    await settle()
    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(2)
  })

  it('asks at once when SignalR reconnects', async () => {
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    reconnect()
    await settle()

    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(2)
  })

  describe('what it reports', () => {
    it('says queued, then running, once for each change and not at every poll', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockResolvedValue(status('Queued'))
      followUnmatchedScanJob('job-1', onState)
      await settle()
      await vi.advanceTimersByTimeAsync(5_000)
      getUnmatchedScanStatus.mockResolvedValue(status('Processing'))
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(onState.mock.calls).toEqual([[{ kind: 'queued' }], [{ kind: 'running' }]])
    })

    it('keeps the job blocking a queued one', async () => {
      const onState = vi.fn()
      const blockedBy = { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:40:00Z' }
      getUnmatchedScanStatus.mockResolvedValue(status('Queued', { blockedBy }))

      followUnmatchedScanJob('job-1', onState)
      await settle()

      expect(onState).toHaveBeenCalledExactlyOnceWith({ kind: 'queued', blockedBy })
    })

    it('reports a queued job again when the job blocking it changes, and not when it does not', async () => {
      const onState = vi.fn()
      const firstBlocker = { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:40:00Z' }
      const nextBlocker = { rootFolderPath: '/srv/third', startedAt: '2026-10-21T10:45:00Z' }
      getUnmatchedScanStatus.mockResolvedValue(status('Queued', { blockedBy: firstBlocker }))
      followUnmatchedScanJob('job-1', onState)
      await settle()
      await vi.advanceTimersByTimeAsync(5_000)
      getUnmatchedScanStatus.mockResolvedValue(status('Queued', { blockedBy: { ...nextBlocker } }))
      await vi.advanceTimersByTimeAsync(5_000)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(onState.mock.calls).toEqual([
        [{ kind: 'queued', blockedBy: firstBlocker }],
        [{ kind: 'queued', blockedBy: nextBlocker }],
      ])
    })

    it('fetches the results once when it completed, reports them and stops', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockResolvedValue(status('Completed'))
      followUnmatchedScanJob('job-1', onState)
      await settle()
      await vi.advanceTimersByTimeAsync(60_000)

      expect(onState).toHaveBeenCalledExactlyOnceWith({ kind: 'completed', response: results })
      expect(getUnmatchedResults).toHaveBeenCalledExactlyOnceWith('job-1')
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(1)
    })

    it('fetches the results again at the next poll when the first fetch failed', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockResolvedValue(status('Completed'))
      getUnmatchedResults.mockRejectedValueOnce(
        Object.assign(new Error('Bad gateway'), { status: 502 }),
      )
      followUnmatchedScanJob('job-1', onState)
      await settle()
      expect(onState).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(5_000)

      expect(onState).toHaveBeenCalledExactlyOnceWith({ kind: 'completed', response: results })
    })

    // A held failed job's status carries no reason: its results do
    it('reads why a held scan failed from its results', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockResolvedValue(status('Failed'))
      getUnmatchedResults.mockResolvedValue({
        jobExternalId: 'job-1',
        status: 'Failed',
        error: 'The unmatched scan failed.',
        errorReason: 'folder-changed',
        items: [],
      })

      followUnmatchedScanJob('job-1', onState)
      await settle()

      expect(onState).toHaveBeenCalledExactlyOnceWith({
        kind: 'failed',
        error: 'The unmatched scan failed.',
        reason: 'folder-changed',
      })
    })

    it('takes the reason of a failed job record from its status, without its results', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockResolvedValue(
        status('Failed', { errorReason: 'start-unanswered' }),
      )

      followUnmatchedScanJob('job-1', onState)
      await settle()

      expect(onState).toHaveBeenCalledExactlyOnceWith({
        kind: 'failed',
        error: null,
        reason: 'start-unanswered',
      })
      expect(getUnmatchedResults).not.toHaveBeenCalled()
    })

    it('says it failed without a reason when the results of a failed scan cannot be read', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockResolvedValue(status('Failed'))
      getUnmatchedResults.mockRejectedValue(new Error('Network error'))

      followUnmatchedScanJob('job-1', onState)
      await settle()

      expect(onState).toHaveBeenCalledExactlyOnceWith({
        kind: 'failed',
        error: null,
        reason: 'scan-failed',
      })
    })

    it.each([
      ['Canceled', {}, { kind: 'canceled' }],
      ['Replaced', { replacedBy: 'newer-job' }, { kind: 'replaced', replacedBy: 'newer-job' }],
      ['Expired', {}, { kind: 'expired' }],
    ])('reports %s and stops', async (serverStatus, extra, expected) => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockResolvedValue(status(serverStatus, extra))

      followUnmatchedScanJob('job-1', onState)
      await settle()
      await vi.advanceTimersByTimeAsync(60_000)

      expect(onState).toHaveBeenCalledExactlyOnceWith(expected)
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(1)
    })

    it('reports a job the server does not know as invalid, and stops', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockRejectedValue(notFound())

      followUnmatchedScanJob('job-1', onState)
      await settle()
      await vi.advanceTimersByTimeAsync(60_000)

      expect(onState).toHaveBeenCalledExactlyOnceWith({ kind: 'invalid' })
      expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(1)
    })

    it('goes on asking after an error, until the server answers', async () => {
      const onState = vi.fn()
      getUnmatchedScanStatus.mockRejectedValueOnce(
        Object.assign(new Error('Bad gateway'), { status: 502 }),
      )
      followUnmatchedScanJob('job-1', onState)
      await settle()
      expect(onState).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(5_000)

      expect(onState).toHaveBeenCalledExactlyOnceWith({ kind: 'running' })
    })
  })

  // A slow answer: the poll interval passing meanwhile adds no request; an end event arriving
  // meanwhile asks once more, as the check in flight may predate the end
  it.each([
    ['a poll tick', () => vi.advanceTimersByTimeAsync(5_000), 1],
    [
      'its end event',
      async () => {
        for (const handler of [...signalR.scanComplete]) handler({ jobExternalId: 'job-1' })
      },
      2,
    ],
  ])('during a slow check, %s makes as many requests as it needs', async (_, during, requests) => {
    let answer!: (value: unknown) => void
    getUnmatchedScanStatus.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    )
    followUnmatchedScanJob('job-1', vi.fn())

    await during()
    answer(status('Processing'))
    await settle()
    await settle()

    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(requests)
  })

  it('leaves no listener and no timer behind once stopped', async () => {
    const stop = followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    stop()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(getUnmatchedScanStatus).toHaveBeenCalledTimes(1)
    expect(signalR.scanComplete.size + signalR.connected.size + signalR.disconnected.size).toBe(0)
  })

  it('leaves no listener and no timer behind once the job ended', async () => {
    getUnmatchedScanStatus.mockResolvedValue(status('Canceled'))
    followUnmatchedScanJob('job-1', vi.fn())
    await settle()

    expect(signalR.scanComplete.size + signalR.connected.size + signalR.disconnected.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
