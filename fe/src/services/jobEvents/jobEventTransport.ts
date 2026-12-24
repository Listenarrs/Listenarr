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
import { apiService } from '@/services/api'
import { NETWORK_ERROR_MESSAGE } from '@/services/httpStatus'
import { JOB_EVENT_REQUEST_TIMEOUT_MS } from '@/services/jobEvents/jobEventConstants'
import {
  JobEventRequestError,
  type JobCommandBody,
  type JobEventTransport,
  type JobQueryBody,
} from '@/services/jobEvents/jobEventTypes'

// The service's two HTTP calls, through the app's own request path (auth, antiforgery, the base url). What
// the api service throws is turned into what the service branches on: the refusal's status and its body
// (the server's error code), or no status when there was no answer

interface JobEventApi {
  postJson: (endpoint: string, body: unknown, signal?: AbortSignal) => Promise<unknown>
}

const COMMANDS_ENDPOINT = '/job-events/commands'
const QUERIES_ENDPOINT = '/job-events/queries'

function bodyOf(thrown: { body?: unknown }): unknown {
  if (typeof thrown.body !== 'string') return thrown.body
  try {
    return JSON.parse(thrown.body)
  } catch {
    return thrown.body
  }
}

// What the api service throws when the fetch itself failed (the network, or the request aborted)
function isNoAnswer(thrown: unknown): boolean {
  if (thrown instanceof TypeError) return true
  if (thrown instanceof DOMException && thrown.name === 'AbortError') return true
  return thrown instanceof Error && thrown.message === NETWORK_ERROR_MESSAGE
}

export function toRequestError(thrown: unknown): JobEventRequestError {
  const message = thrown instanceof Error ? thrown.message : 'The request failed'
  const { status, body, retryAfter } = (thrown ?? {}) as {
    status?: unknown
    body?: unknown
    retryAfter?: unknown
  }
  if (typeof status === 'number') {
    const waitMs = typeof retryAfter === 'number' && retryAfter > 0 ? retryAfter * 1000 : null
    return new JobEventRequestError(message, status, bodyOf({ body }), false, waitMs)
  }
  if (isNoAnswer(thrown)) return new JobEventRequestError(message, null)
  // An answer the page could not read (or a failure of its own): asking again gets the same
  return new JobEventRequestError(message, null, undefined, true)
}

// One request, given up when the server leaves it unanswered past the timeout: the fetch then fails as it
// does with no network
async function post(api: JobEventApi, endpoint: string, body: unknown): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), JOB_EVENT_REQUEST_TIMEOUT_MS)
  // The timeout also gives up a request that is not at the fetch yet (waiting for the antiforgery
  // token), which the signal alone does not reach
  const timedOut = new Promise<never>((_resolve, reject) =>
    controller.signal.addEventListener('abort', () =>
      reject(new DOMException('The request timed out', 'AbortError')),
    ),
  )
  const posted = api.postJson(endpoint, body, controller.signal)
  // Given up, its late failure is nobody's
  posted.catch(() => undefined)
  try {
    return await Promise.race([posted, timedOut])
  } catch (thrown) {
    throw toRequestError(thrown)
  } finally {
    clearTimeout(timer)
  }
}

export function createHttpJobEventTransport(api: JobEventApi = apiService): JobEventTransport {
  return {
    command: (body: JobCommandBody) => post(api, COMMANDS_ENDPOINT, body),
    query: (body: JobQueryBody) => post(api, QUERIES_ENDPOINT, body),
  }
}
