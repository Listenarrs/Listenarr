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

// The job event service asks the server as soon as the app opens, before the antiforgery token the app
// fetches at startup has come: a request without it is refused by the server (and logged as a failure),
// so the job event calls wait for a token first, like the token every other unsafe request carries.
const TOKEN = 'the-token'

describe('api: the job event calls carry the antiforgery token', () => {
  let sent: Array<{ url: string; token: string | undefined }>

  beforeEach(() => {
    sent = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : (input as Request).url
        if (url.endsWith('/antiforgery/token'))
          return new Response(JSON.stringify({ token: TOKEN }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        const token = (init?.headers as Record<string, string> | undefined)?.['X-XSRF-TOKEN']
        sent.push({ url, token })
        return token === TOKEN
          ? new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          : new Response(JSON.stringify({ message: 'Invalid or missing CSRF token' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            })
      }),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('sends the first command and the first query with the token, with no refused try before', async () => {
    vi.resetModules()
    const { apiService } = await vi.importActual<typeof import('@/services/api')>('@/services/api')

    // Both go out together, as the service's first calls do when the app opens
    await Promise.all([
      apiService.postJson('/job-events/queries', { query: 'list' }),
      apiService.postJson('/job-events/commands', { command: 'start' }),
    ])

    expect(sent.map(({ token }) => token)).toEqual([TOKEN, TOKEN])
    const tokenFetches = (fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([input]) =>
      String(input).endsWith('/antiforgery/token'),
    )
    expect(tokenFetches).toHaveLength(1)
  })

  it('gives its signal to the fetch, so a request left unanswered can be given up', async () => {
    vi.resetModules()
    const { apiService } = await vi.importActual<typeof import('@/services/api')>('@/services/api')
    const controller = new AbortController()

    await apiService.postJson('/job-events/queries', { query: 'list' }, controller.signal)

    const [, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(
      ([input]) => !String(input).endsWith('/antiforgery/token'),
    )!
    expect((init as RequestInit).signal).toBe(controller.signal)
  })
})
