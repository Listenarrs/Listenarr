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
import { JOB_EVENT_REQUEST_TIMEOUT_MS } from '@/services/jobEvents/jobEventConstants'
import { NETWORK_ERROR_MESSAGE } from '@/services/httpStatus'
import { createHttpJobEventTransport, toRequestError } from '@/services/jobEvents/jobEventTransport'

describe('job events: the HTTP transport', () => {
  it('posts the command and the query through the api service and gives the answer', async () => {
    const api = {
      postJson: vi.fn(async (endpoint: string) =>
        endpoint === '/job-events/commands' ? { outcome: 'started' } : { jobs: [] },
      ),
    }
    const transport = createHttpJobEventTransport(api)

    const command = {
      browserId: 'b',
      sessionId: 's',
      jobType: 'UnmatchedScan',
      command: 'start',
      payload: {},
    }
    const query = { jobType: 'UnmatchedScan', query: 'list', payload: {} }

    await expect(transport.command(command)).resolves.toEqual({ outcome: 'started' })
    await expect(transport.query(query)).resolves.toEqual({ jobs: [] })
    expect(api.postJson).toHaveBeenCalledWith(
      '/job-events/commands',
      command,
      expect.any(AbortSignal),
    )
    expect(api.postJson).toHaveBeenCalledWith('/job-events/queries', query, expect.any(AbortSignal))
  })

  it('turns a refusal into its status and the code of the server body', async () => {
    const refusal = Object.assign(new Error('API error: 410'), {
      status: 410,
      body: JSON.stringify({ code: 'events_unavailable', message: 'gone' }),
    })
    const transport = createHttpJobEventTransport({
      postJson: vi.fn(async () => {
        throw refusal
      }),
    })

    await expect(
      transport.query({ jobType: 'UnmatchedScan', query: 'replay', payload: {} }),
    ).rejects.toMatchObject({ status: 410, code: 'events_unavailable', isRetryable: false })
  })

  it('keeps a body that is not JSON as it is, with no code', () => {
    const error = toRequestError(
      Object.assign(new Error('x'), { status: 502, body: '<html>bad gateway</html>' }),
    )

    expect(error.status).toBe(502)
    expect(error.code).toBeNull()
    expect(error.body).toBe('<html>bad gateway</html>')
    expect(error.isRetryable).toBe(true)
  })

  it('has no status for a request that got no answer, and it may be sent again', () => {
    const error = toRequestError(new TypeError('Failed to fetch'))

    expect(error.status).toBeNull()
    expect(error.isRetryable).toBe(true)
  })

  it.each([
    [408, true],
    [429, true],
    [500, true],
    [503, true],
    [400, false],
    [401, false],
    [404, false],
    [409, false],
    [410, false],
  ])('a refusal with status %s may be sent again: %s', (status, retryable) => {
    const error = toRequestError(Object.assign(new Error('refused'), { status }))

    expect(error.isRetryable).toBe(retryable)
  })

  it('may send again after the api service reported no answer from the network', () => {
    const error = toRequestError(new Error(NETWORK_ERROR_MESSAGE))

    expect(error.status).toBeNull()
    expect(error.isRetryable).toBe(true)
  })

  it('does not send again a request whose answer could not be read: sending it again says the same', () => {
    const error = toRequestError(new SyntaxError('Unexpected token < in JSON'))

    expect(error.isRetryable).toBe(false)
  })

  describe('a request that hangs', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    // An api that never answers, and gives up (as a fetch does) when its signal aborts
    const hangingApi = () => ({
      postJson: vi.fn(
        (_endpoint: string, _body: unknown, signal?: AbortSignal) =>
          new Promise<unknown>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error(NETWORK_ERROR_MESSAGE)))
          }),
      ),
    })
    const query = { jobType: 'UnmatchedScan', query: 'replay', payload: {} }

    it('gives up a request whose api does not look at the signal (it waits for the token), too', async () => {
      const transport = createHttpJobEventTransport({
        postJson: vi.fn(() => new Promise<unknown>(() => undefined)),
      })
      const failure = transport.query(query).catch((error: unknown) => error)

      await vi.advanceTimersByTimeAsync(JOB_EVENT_REQUEST_TIMEOUT_MS)

      expect(await failure).toMatchObject({ status: null, isRetryable: true })
    })

    it('reads the wait a 429 asks for, in seconds, as milliseconds', () => {
      const error = toRequestError(
        Object.assign(new Error('API error: 429'), { status: 429, retryAfter: 7 }),
      )

      expect(error.retryAfterMs).toBe(7_000)
    })

    it('is given up after the request timeout, as no answer that may be sent again', async () => {
      const transport = createHttpJobEventTransport(hangingApi())
      const failure = transport.query(query).catch((error: unknown) => error)
      let settled = false
      void failure.then(() => (settled = true))

      await vi.advanceTimersByTimeAsync(JOB_EVENT_REQUEST_TIMEOUT_MS - 1)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)

      expect(await failure).toMatchObject({ status: null, isRetryable: true })
    })

    it('leaves no timer behind when the server answers', async () => {
      const transport = createHttpJobEventTransport({ postJson: vi.fn(async () => ({})) })

      await transport.query(query)

      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
