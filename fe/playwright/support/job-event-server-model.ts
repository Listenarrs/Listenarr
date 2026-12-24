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
// The shapes and constants the job event server stub shares with its controls
import type { ApiReply, LibraryImportUnmatchedFile, RecordedRequest } from './api-stubs.js'

type ServerStatus =
  | 'Queued'
  | 'Processing'
  | 'Completed'
  | 'Failed'
  | 'Canceled'
  | 'Replaced'
  | 'Expired'

/** The job a queued or joined scan waits for, as the server names it. */
/** The scan ahead of a queued one, as the server tells it: `status` is what the blocker is when read. */
export type ScanBlocker = {
  rootFolderPath: string
  startedAt: string
  status?: 'Queued' | 'Processing' | 'Canceled' | 'Failed'
}

/** Who did something: a browser, and the tab of it. */
export type Actor = { browserId: string; sessionId: string }

/** The pages' side of the server: one hub per routed page. */
export type EventPusher = {
  push: (eventName: string, event: unknown) => Promise<void>
  drop: () => Promise<void>
}

/** A Library Import scan stubbed by `stubLibraryImportScanJob`, running until the test ends it. */
export type LibraryImportScanJob = {
  /** Completed with these items; `expiresAt`: when the server says it removes the job (default in an hour). */
  finish: (
    items: LibraryImportUnmatchedFile[],
    options?: { expiresAt?: string; warnings?: string[] },
  ) => void
  /** Failed with the reason the events carry (default `scan-failed`, as the server). */
  fail: (error: string, errorReason?: string) => void
  /** The server no longer holds the job (a restart): its events stop, the list no longer has it. */
  forget: () => void
  /** Canceled by someone else (another browser). */
  cancel: () => void
  /** Canceled from another tab of the page's browser. */
  cancelFromAnotherTab: () => void
  /**
   * Completed on the server, with no event sent: the pages find out when they ask (a resync, the
   * periodic check of the latest event, a cancel that finds it done).
   */
  finishUnseen: (items: LibraryImportUnmatchedFile[]) => void
  /** A queued job's turn came: it runs. */
  run: () => void
  /** Canceled by another browser, with no event sent: the pages learn it from what drops the scan. */
  cancelUnseen: () => void
  /** A newer scan of the folder completed: the server no longer holds this job, and says which replaced it. */
  replace: (replacedBy: string) => void
  /** The hour the server keeps an ended job passed: it no longer holds it. */
  expire: () => void
  /** The id the page's start gave the scan (null before the start). */
  id: () => string | null
}

export type LibraryImportScanJobOptions = {
  /**
   * The scan was started by another browser: while it is queued or running, every start of its folder
   * joins it, answered with its id. The server holds it from the moment it is stubbed.
   */
  startedElsewhere?: boolean
  /** Who started the held scan, when it is not another browser: a tab of the page's own browser, say. */
  startedBy?: Actor
  /** Who already answered the question of a queued scan ("Queue my scan"). */
  acknowledgedBy?: Actor
  /**
   * The job is the page's own, but another job (of any folder) is active ahead of it: the start answers
   * `queued` with this blocker, until `run`.
   */
  queuedBehind?: ScanBlocker
  /** The start's answer is held back until this settles: the page may leave Library Import meanwhile. */
  holdStartUntil?: Promise<unknown>
  /** The server refuses the start with this code and message (the folder cannot be scanned, ...). */
  refuseStartWith?: { statusCode: number; code: string; message: string }
  /**
   * The server does what the first send of a start asks (the scan joined) but its answer never reaches the
   * page: the page sends it again, with `resend: true`.
   */
  loseFirstStartAnswer?: boolean
  /** The cancel's answer is held back until this settles: the page's cancel is on its way meanwhile. */
  holdCancelUntil?: Promise<unknown>
  /** The scan ends at once with these items, as soon as it is started. */
  finishAtStartWith?: LibraryImportUnmatchedFile[]
}

export type Scan = {
  id: string
  rootFolderId: number
  name: string
  status: ServerStatus
  items: LibraryImportUnmatchedFile[]
  warnings?: string[]
  error?: string
  errorReason?: string
  replacedBy?: string
  blockedBy?: ScanBlocker
  enqueuedAt: string
  completedAt?: string
  expiresAt?: string
  origin: Actor
  joinedBy: Actor[]
  acknowledgedBy: Actor | null
  /** The job ahead ended and nobody had answered the wait: the server started the scan by itself. */
  settledAutomatically?: boolean
  lastChangeBy: Actor | null
  /** How it ended, once the server dropped it as replaced: what its event carries as `ended`. */
  ended?: Record<string, unknown>
  eventId: string | null
  // Completed on the server with nobody told: its events say it runs until a page asks
  unseenEnd?: { items: LibraryImportUnmatchedFile[] }
  held: boolean
  // The ids of the starts that joined it, kept so a start sent again is answered with this scan or its end
  joinedIds: Set<string>
  // The answer to the first start that joined it was lost (`loseFirstStartAnswer`)
  startAnswerLost?: boolean
  options: LibraryImportScanJobOptions
}

/** The server drops an ended scan as replaced: its event carries how the scan ended, and none who changed it. */
export function replaceScan(scan: Scan, replacedBy: string) {
  const completed = scan.status === 'Completed'
  scan.ended = {
    status: scan.status,
    completedAt: scan.completedAt ?? null,
    count: completed ? scan.items.length : null,
    warningCount: completed ? (scan.warnings?.length ?? 0) : null,
    errorReason: scan.status === 'Failed' ? (scan.errorReason ?? DEFAULT_FAILURE_REASON) : null,
    lastChangeBy: scan.lastChangeBy,
  }
  Object.assign(scan, { status: 'Replaced', replacedBy })
}

/** Canceled by another browser at a known time, with no event sent. */
export function cancelScanUnseen(scan: Scan) {
  Object.assign(scan, {
    status: 'Canceled',
    completedAt: '2026-01-01T09:05:00Z',
    lastChangeBy: ELSEWHERE,
  })
}

export const ELSEWHERE: Actor = { browserId: 'browser-elsewhere', sessionId: 'tab-elsewhere' }
export const SAME_BROWSER_OTHER_TAB_SESSION = 'tab-another-tab'
export const ELSEWHERE_BLOCKER: ScanBlocker = {
  rootFolderPath: '/another-browser',
  startedAt: '2026-01-01T00:00:00Z',
  status: 'Processing',
}
export const DEFAULT_FAILURE_REASON = 'scan-failed'
export const RESULTS_KEPT_MS = 3_600_000
export const EVENT_REPLAY_LIMIT = 300
export const JOB_TYPE = 'UnmatchedScan'
export const isActive = (status: ServerStatus) => status === 'Queued' || status === 'Processing'
export const aliasOf = (base: string, scan: Scan) => (scan.name ? `${base}-${scan.name}` : base)
export const sameActor = (left: Actor | null, right: Actor | null) =>
  !!left && !!right && left.browserId === right.browserId && left.sessionId === right.sessionId

export type Note = (alias: string, request: RecordedRequest, reply: ApiReply) => void
export const unreachableReply: ApiReply = {
  statusCode: 503,
  body: { message: 'Service unavailable' },
}

// The event the server sends for a scan's current state
export function jobEventEnvelope(scan: Scan, triggeredBy: Actor | null, rootFolderPath: string) {
  return {
    jobType: JOB_TYPE,
    jobExternalId: scan.id,
    eventId: scan.eventId,
    triggeredBy,
    origin: scan.origin,
    lastChangeBy: scan.ended ? null : scan.lastChangeBy,
    payload: {
      status: scan.status,
      rootFolderPath: rootFolderPath,
      startedAt: scan.enqueuedAt,
      blockedBy: scan.status === 'Queued' ? (scan.blockedBy ?? null) : null,
      replacedBy: scan.replacedBy ?? null,
      count: scan.status === 'Completed' ? scan.items.length : null,
      warningCount: scan.warnings?.length ?? null,
      error: scan.error ?? null,
      errorReason: scan.status === 'Failed' ? (scan.errorReason ?? DEFAULT_FAILURE_REASON) : null,
      canceled: scan.status === 'Canceled' ? true : null,
      settledAutomatically: scan.settledAutomatically ?? false,
      joinedBy: scan.joinedBy,
      acknowledgedBy: scan.acknowledgedBy,
      ...(scan.ended ? { ended: scan.ended } : {}),
    },
  }
}

// The events a replay answers: those of the buffer inside one of the ranges asked (after, until excluded)
export function replayedEvents(
  buffer: Array<{ eventId: string; envelope: unknown; lost: boolean }>,
  ranges: Array<{ after: string; until?: string }>,
) {
  const countOf = (eventId: string) => Number(eventId.split('-')[1])
  const events = buffer.filter(({ eventId }) =>
    ranges.some(
      (range) =>
        countOf(eventId) > countOf(range.after) &&
        (range.until === undefined || countOf(eventId) < countOf(range.until)),
    ),
  )
  return {
    events: events.map(({ envelope }) => envelope),
    lost: events.some((event) => event.lost),
  }
}

/** The events the server's replay buffer keeps (the last ones), as the backend's default. */
export const REPLAY_BUFFER_SIZE = 500
// The ids that joined a scan the server keeps (the backend's UnmatchedScanJob.MaxJoinedIds): a join past it is
// answered joined, and its id and tab are not kept
export const MAX_JOINED_IDS = 100
