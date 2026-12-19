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
// What the job event service and its parts share. The shapes are the server's (JobEventEnvelopes.cs,
// JobEventHandling.cs): an envelope for every event, the two ids of who acted, typed answers

// "<bootTimestamp>-<count>" read into numbers (see jobEventId.ts)
export interface JobEventId {
  boot: number
  count: number
}

// Who acted: the browser (shared by its tabs) and the tab. No personal data
export interface JobEventOrigin {
  browserId: string
  sessionId: string
}

// Every event the server sends, live or replayed: the fields every job type has, then the type's own in
// payload. An empty field is an explicit null
export interface JobEventEnvelope<Payload = Record<string, unknown>> {
  jobType: string
  jobExternalId: string | null
  eventId: string
  // The command that caused the change; null for a change the server made by itself
  triggeredBy: JobEventOrigin | null
  // Who started the job
  origin: JobEventOrigin | null
  // The triggeredBy of the job's latest event
  lastChangeBy: JobEventOrigin | null
  payload: Payload
}

// The SignalR events of the service: every job event, and the server telling a type to resync
export const JOB_EVENT_OVERFLOW = 'JobEventsOverflow'

// The answers the service asks for itself
export interface LatestAnswer {
  bootTimestamp: number
  eventReplayLimit: number
  // Each job type's last queued event, null while it has none since the boot
  latestEventIds: Record<string, string | null>
}

export interface ReplayRange {
  after: string
  until?: string
}

export interface ReplayAnswer {
  events: JobEventEnvelope[]
}

// What a type's resync reports once it has replaced the type's state: where the server's events stood
export interface ResyncAnswer {
  latestEventId: string | null
  bootTimestamp: number
  eventReplayLimit: number
}

// The codes of the server's refusals the service branches on
export const REPLAY_REFUSAL_CODES = [
  'replay_limit_exceeded',
  'events_unavailable',
  'boot_mismatch',
  'invalid_ranges',
] as const

// Told to every type's handler: nothing the server said, something that happened to the tab
export type JobLocalEvent =
  | { kind: 'RequestFailed'; jobType: string; request: string; error: JobEventRequestError }
  | { kind: 'ConnectionLost' }
  | { kind: 'ConnectionRestored' }

// What a job type gives the service: how an event changes its stores, and how to fetch its whole state
export interface JobTypeHandler {
  // Applies one event, in event id order. An error leaves the stores unsure: the type resyncs
  applyEvent: (event: JobEventEnvelope) => void
  // Fetches the type's state from scratch and replaces it (the queries a new browser sends)
  resync: () => Promise<ResyncAnswer>
  onLocalEvent?: (event: JobLocalEvent) => void
}

// A request the server refused (status, and the body's code), or one that got no answer (no status)
export class JobEventRequestError extends Error {
  readonly status: number | null
  readonly code: string | null
  readonly body: unknown

  constructor(message: string, status: number | null, body?: unknown) {
    super(message)
    this.name = 'JobEventRequestError'
    this.status = status
    this.body = body
    this.code =
      typeof body === 'object' &&
      body !== null &&
      typeof (body as { code?: unknown }).code === 'string'
        ? (body as { code: string }).code
        : null
  }

  // No answer, or the server failed: the same request may work later. A refusal (4xx) will not
  get isRetryable(): boolean {
    return this.status === null || this.status >= SERVER_ERROR_STATUS
  }
}

const SERVER_ERROR_STATUS = 500

// The two HTTP calls of the service, as the app (or a test) provides them
export interface JobEventTransport {
  command: (body: JobCommandBody) => Promise<unknown>
  query: (body: JobQueryBody) => Promise<unknown>
}

export interface JobCommandBody {
  browserId: string
  sessionId: string
  jobType: string
  command: string
  payload: unknown
}

export interface JobQueryBody {
  jobType: string
  query: string
  payload: unknown
}

// Where the events come from: SignalR in the app, a stub in the tests
export interface JobEventSource {
  // An event, named as the server sent it (UnmatchedScanJobChanged, JobEventsOverflow...)
  onEvent: (listener: (eventName: string, event: unknown) => void) => () => void
  // The connection came back (or came the first time): events may have been missed
  onConnected: (listener: () => void) => () => void
  onDisconnected: (listener: () => void) => () => void
}
