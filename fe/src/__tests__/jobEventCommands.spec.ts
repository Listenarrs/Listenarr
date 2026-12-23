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
  MAX_RETRY_AFTER_MS,
  REQUEST_RESEND_DELAYS_MS,
} from '@/services/jobEvents/jobEventConstants'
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
        resend: false,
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
    // The same command each time; the server tells a lost first send from a lost answer by `resend`
    const [first, ...resent] = t.sentCommands
    expect(first!.resend).toBe(false)
    for (const body of resent) expect(body).toEqual({ ...first, resend: true })
  })

  it('waits at least what a 429 asks for before it sends again, up to a cap', async () => {
    const t = setUpService()
    let tries = 0
    t.answerCommand('cancel', () => {
      if (++tries === 1) throw new JobEventRequestError('slow down', 429, undefined, false, 20_000)
      if (tries === 2)
        throw new JobEventRequestError('slow down', 429, undefined, false, 24 * 60 * 60 * 1000)
      return { status: 'Canceled' }
    })

    const answered = t.service.command(TYPE, 'cancel', { jobExternalId: 'scan-a' })
    await vi.advanceTimersByTimeAsync(REQUEST_RESEND_DELAYS_MS[0]!)
    expect(t.sentCommands).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20_000 - REQUEST_RESEND_DELAYS_MS[0]!)
    expect(t.sentCommands).toHaveLength(2)
    // A day asked for is waited no longer than the cap
    await vi.advanceTimersByTimeAsync(MAX_RETRY_AFTER_MS)

    await expect(answered).resolves.toEqual({ status: 'Canceled' })
  })

  it.each([['command'], ['query']] as const)(
    'drops a %s that waited for a resend across a sign-out: it is never sent as the next user',
    async (kind) => {
      const t = setUpService()
      const answer = () => {
        throw new JobEventRequestError('slow down', 429, undefined, false, 20_000)
      }
      t.answerCommand('cancel', answer)
      t.answerQuery('status', answer)
      const sent = () => (kind === 'command' ? t.sentCommands : t.sentQueries)
      const asked =
        kind === 'command'
          ? t.service.command(TYPE, 'cancel', { jobExternalId: 'scan-a' })
          : t.service.query(TYPE, 'status', { jobExternalId: 'scan-a' })
      const outcome = asked.then(
        () => 'sent',
        (error: unknown) => error,
      )
      await vi.advanceTimersByTimeAsync(1)
      expect(sent()).toHaveLength(1)

      t.service.stop()
      await vi.advanceTimersByTimeAsync(20_000 + ALL_RESEND_DELAYS_MS)

      expect(sent()).toHaveLength(1)
      expect(await outcome).toMatchObject({ message: expect.stringMatching(/stopped/i) })
    },
  )

  it('sends resend false on the first send of every command, and never on a repeated command', async () => {
    const t = setUpService()
    t.answerCommand('cancel', () => ({ status: 'Canceled' }))

    await t.service.command(TYPE, 'cancel', { jobExternalId: 'scan-a' })
    await t.service.command(TYPE, 'cancel', { jobExternalId: 'scan-a' })

    expect(t.sentCommands.map((body) => body.resend)).toEqual([false, false])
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

  it('gives up after the resend delays and gives the last failure', async () => {
    const t = setUpService()
    t.answerCommand('start', () => {
      throw new JobEventRequestError('server error', 503)
    })

    const failure = t.service.command(TYPE, 'start', START).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(ALL_RESEND_DELAYS_MS)

    expect(await failure).toMatchObject({ status: 503 })
    expect(t.sentCommands).toHaveLength(REQUEST_RESEND_DELAYS_MS.length + 1)
  })

  it.each([408, 429])('sends a command again when the server answers %s', async (status) => {
    const t = setUpService()
    let tries = 0
    t.answerCommand('cancel', () => {
      if (++tries < 2) throw new JobEventRequestError('later', status)
      return { status: 'Canceled' }
    })

    const answered = t.service.command(TYPE, 'cancel', { jobExternalId: 'scan-a' })
    await vi.advanceTimersByTimeAsync(REQUEST_RESEND_DELAYS_MS[0]!)

    await expect(answered).resolves.toEqual({ status: 'Canceled' })
    expect(t.sentCommands).toHaveLength(2)
  })

  it('logs the refusal it gives as final, with the request it refused', async () => {
    const t = setUpService()
    t.answerCommand('start', () => {
      throw new JobEventRequestError('conflict', 409, { code: 'job_id_conflict' })
    })

    await t.service.command(TYPE, 'start', START).catch(() => undefined)

    expect(t.log.debug).toHaveBeenCalledWith(
      expect.stringContaining('start'),
      expect.objectContaining({ status: 409, code: 'job_id_conflict' }),
    )
  })
})
