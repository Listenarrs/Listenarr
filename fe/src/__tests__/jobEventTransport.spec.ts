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
import { describe, expect, it, vi } from 'vitest'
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
    expect(api.postJson).toHaveBeenCalledWith('/job-events/commands', command)
    expect(api.postJson).toHaveBeenCalledWith('/job-events/queries', query)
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
})
