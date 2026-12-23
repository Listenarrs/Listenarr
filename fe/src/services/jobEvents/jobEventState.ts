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
import type {
  JobEventEnvelope,
  JobEventId,
  JobEventTransport,
  JobEventSource,
  JobTypeHandler,
} from '@/services/jobEvents/jobEventTypes'

// What one job type keeps in a tab while the service runs. Nothing here is shared with another tab: each
// tab is its own client of the server
export interface TypeState {
  jobType: string
  handler: JobTypeHandler
  // The last event applied in the current boot; null until the first sync. After a sync that found no
  // event, count -1: the next expected one is count 0
  last: JobEventId | null
  // The recent events by id, with the job each was about: a replay is known, an inconsistency is not
  known: Map<string, string | null>
  // Events that came while a catch-up or a resync ran (or the type is out of sync), to play after
  held: JobEventEnvelope[]
  busy: 'catchUp' | 'resync' | null
  // The held queue filled during a resync: the answer may predate it, so it resyncs again
  resyncAgain: boolean
  // When the type last resynced, to count them in a window
  resyncTimes: number[]
  outOfSync: boolean
}

// What the tab shows of its syncing: the red message and its progress
export interface SyncStatus {
  outOfSync: boolean
  // The series of tries that is running, with when the next one comes (null while one is under way)
  trying: { attempt: number; of: number; nextTryAt: number | null } | null
}

export interface Logger {
  debug: (message: string, ...details: unknown[]) => void
  warn: (message: string, ...details: unknown[]) => void
  error: (message: string, ...details: unknown[]) => void
}

// What the service is given: the app's, or a test's
export interface JobEventServiceDeps {
  source: JobEventSource
  transport: JobEventTransport
  browserId: () => string
  sessionId: () => string
  isVisible: () => boolean
  now: () => number
  log: Logger
}

// What the parts of the service call on each other
export interface ServiceContext {
  deps: JobEventServiceDeps
  types: Map<string, TypeState>
  status: SyncStatus
  // The server's one limit, from its last answer
  replayLimit: { value: number }
  // Changes at every stop: a request or a series that began before it must not write state after it
  epoch: () => number
  ask: <T>(jobType: string, query: string, payload: unknown) => Promise<T>
  sleep: (ms: number) => Promise<void>
  // The event table, for one event of a type that is free to take it
  process: (state: TypeState, event: JobEventEnvelope) => void
  // Plays events in id order, from a catch-up or a resync; false when a gap is left
  playInOrder: (state: TypeState, events: JobEventEnvelope[]) => boolean
  hold: (state: TypeState, event: JobEventEnvelope) => void
  catchUp: (state: TypeState, options?: { fromLast?: boolean }) => Promise<void>
  resync: (state: TypeState, reason: string) => Promise<void>
  resyncAll: (reason: string) => void
  // Whether the type is asking for its first state: it fetches it itself, nothing else starts one
  isFirstSyncing: (state: TypeState) => boolean
}
