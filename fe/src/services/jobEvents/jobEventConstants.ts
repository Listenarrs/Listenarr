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
// Every named number of the job event service: what a tab does by itself (checks, retries) and how much
// it holds. The replay limit and the boot are the server's, taken from its answers; the limit here is
// only the default until the first answer.

// The same default as the server's one limit for the server and the tabs: more missed events than this
// are fetched by a resync, not replayed
export const DEFAULT_EVENT_REPLAY_LIMIT = 300
// A visible tab asks the server for each type's latest event id this often, so a lost last event is found
export const LATEST_CHECK_INTERVAL_MS = 30_000
// Events held while a catch-up or a resync is under way; past it the type resyncs (again)
export const HELD_EVENTS_LIMIT = 200
// Events remembered by id, to know a replay from an inconsistency
export const KNOWN_EVENTS_LIMIT = 500
// A request with no answer (the network, a 5xx) is sent again after these delays, then given up
export const REQUEST_RESEND_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000]
// A request the server leaves unanswered this long is given up, and sent again as no answer
export const JOB_EVENT_REQUEST_TIMEOUT_MS = 10_000
// A 429 says how long to wait before asking again; a tab waits that long, but never longer than this
export const MAX_RETRY_AFTER_MS = 60_000
// A resync that fails is tried again after a delay that grows each time, up to a cap, a number of
// times in a row; then the tab says it is out of sync
export const RESYNC_FIRST_DELAY_MS = 2_000
export const RESYNC_DELAY_FACTOR = 2
export const RESYNC_MAX_DELAY_MS = 30_000
export const RESYNC_MAX_TRIES = 5
// Fetches in a row a series repeats because a resync was asked meanwhile, before it waits like after a failure
export const RESYNC_MAX_REPEATS = 3
// Too many resyncs of a type in a window count as failed tries
export const RESYNC_WINDOW_MS = 60_000
export const RESYNC_MAX_PER_WINDOW = 3

// The browser's id, shared by its tabs (localStorage), and the tab's own (sessionStorage)
export const BROWSER_ID_STORAGE_KEY = 'listenarr.browserId'
export const SESSION_ID_STORAGE_KEY = 'listenarr.sessionId'

// The channel the browser's tabs tell each other what the user read and dismissed on
export const INTERNAL_EVENTS_CHANNEL = 'listenarr.jobEvents.internal'

export const JOB_EVENTS_COMMANDS_ENDPOINT = '/job-events/commands'
export const JOB_EVENTS_QUERIES_ENDPOINT = '/job-events/queries'
