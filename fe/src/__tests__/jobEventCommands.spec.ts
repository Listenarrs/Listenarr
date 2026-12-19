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
import { REQUEST_RESEND_DELAYS_MS } from '@/services/jobEvents/jobEventConstants'
import { JobEventRequestError } from '@/services/jobEvents/jobEventTypes'
import { OWN_BROWSER, OWN_SESSION, TYPE, setUpService } from './support/jobEventHarness'

// The time every resend of a request takes
const ALL_RESEND_DELAYS_MS = REQUEST_RESEND_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
const START = { rootFolderId: 7, jobExternalId: 'scan-a' }

describe('job events: commands and queries', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('fills in the browser id and the tab id on every command: no store adds them', async () => {
    const t = setUpService()
    t.answerCommand('start', () => ({ jobExternalId: 'scan-a', outcome: 'started' }))

    const answer = await t.service.command(TYPE, 'start', START)

    expect(answer).toEqual({ jobExternalId: 'scan-a', outcome: 'started' })
    expect(t.sentCommands).toEqual([
      {
        browserId: OWN_BROWSER,
        sessionId: OWN_SESSION,
        jobType: TYPE,
        command: 'start',
        payload: START,
      },
    ])
  })

  it('sends a query with its type and payload, and no ids', async () => {
    const t = setUpService()
    t.answerQuery('status', () => ({ status: 'Completed' }))

    await t.service.query(TYPE, 'status', { jobExternalId: 'scan-a' })

    expect(t.sentQueries).toEqual([
      { jobType: TYPE, query: 'status', payload: { jobExternalId: 'scan-a' } },
    ])
  })

  it('sends a command again, the same one, at the resend delays when it gets no answer', async () => {
    const t = setUpService()
    let tries = 0
    t.answerCommand('cancel', () => {
      if (++tries < 3) throw new JobEventRequestError('down', null)
      return { status: 'Canceled' }
    })

    const answered = t.service.command(TYPE, 'cancel', { jobExternalId: 'scan-a' })
    await vi.advanceTimersByTimeAsync(REQUEST_RESEND_DELAYS_MS[0]! + REQUEST_RESEND_DELAYS_MS[1]!)

    await expect(answered).resolves.toEqual({ status: 'Canceled' })
    expect(t.sentCommands).toHaveLength(3)
    expect(new Set(t.sentCommands.map((body) => JSON.stringify(body))).size).toBe(1)
  })

  it('does not send a refused command again, and gives the refusal with its code', async () => {
    const t = setUpService()
    t.answerCommand('start', () => {
      throw new JobEventRequestError('conflict', 409, { code: 'job_id_conflict' })
    })

    const refused = t.service.command(TYPE, 'start', START).catch((error: unknown) => error)
    // Long enough for every resend: a refusal is answered at once and never waits for one
    await vi.advanceTimersByTimeAsync(ALL_RESEND_DELAYS_MS)

    expect(await refused).toMatchObject({ status: 409, code: 'job_id_conflict' })
    expect(t.sentCommands).toHaveLength(1)
  })

  it('gives up after the resend delays and tells the stores the request failed', async () => {
    const t = setUpService()
    t.answerCommand('start', () => {
      throw new JobEventRequestError('server error', 503)
    })

    const failure = t.service.command(TYPE, 'start', START).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(
      REQUEST_RESEND_DELAYS_MS.reduce((sum, delay) => sum + delay, 0),
    )

    expect(await failure).toMatchObject({ status: 503 })
    expect(t.sentCommands).toHaveLength(REQUEST_RESEND_DELAYS_MS.length + 1)
    expect(t.localEvents).toContainEqual(
      expect.objectContaining({ kind: 'RequestFailed', jobType: TYPE, request: 'start' }),
    )
  })

  it('tells the stores the connection was lost when a request gets no answer, and that it is back after one does', async () => {
    const t = setUpService()
    let up = false
    t.answerCommand('cancel', () => {
      if (!up) throw new JobEventRequestError('down', null)
      return { status: 'Canceled' }
    })

    const answered = t.service.command(TYPE, 'cancel', { jobExternalId: 'scan-a' })
    await vi.advanceTimersByTimeAsync(REQUEST_RESEND_DELAYS_MS[0]! - 1)
    expect(t.localEvents).toEqual([{ kind: 'ConnectionLost' }])
    up = true
    await vi.advanceTimersByTimeAsync(REQUEST_RESEND_DELAYS_MS[0]!)
    await answered

    expect(t.localEvents).toEqual([{ kind: 'ConnectionLost' }, { kind: 'ConnectionRestored' }])
  })

  it('tells the stores about the connection from the event source too, once for each change', async () => {
    const t = setUpService()
    await t.startSyncedAt(1)
    t.answerQuery('replay', () => ({ events: [] }))

    t.source.disconnect()
    t.source.disconnect()
    t.source.connect()
    await t.settle()

    expect(t.localEvents).toEqual([{ kind: 'ConnectionLost' }, { kind: 'ConnectionRestored' }])
  })
})
