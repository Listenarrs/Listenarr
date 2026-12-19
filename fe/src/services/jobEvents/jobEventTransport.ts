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
  postJson: (endpoint: string, body: unknown) => Promise<unknown>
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

export function toRequestError(thrown: unknown): JobEventRequestError {
  const message = thrown instanceof Error ? thrown.message : 'The request failed'
  const { status, body } = (thrown ?? {}) as { status?: unknown; body?: unknown }
  if (typeof status === 'number') return new JobEventRequestError(message, status, bodyOf({ body }))
  // The fetch itself failed: the server could not be reached
  return new JobEventRequestError(message, null)
}

export function createHttpJobEventTransport(api: JobEventApi = apiService): JobEventTransport {
  return {
    command: async (body: JobCommandBody) => {
      try {
        return await api.postJson(COMMANDS_ENDPOINT, body)
      } catch (thrown) {
        throw toRequestError(thrown)
      }
    },
    query: async (body: JobQueryBody) => {
      try {
        return await api.postJson(QUERIES_ENDPOINT, body)
      } catch (thrown) {
        throw toRequestError(thrown)
      }
    },
  }
}
