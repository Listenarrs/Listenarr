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
import type { ApiReply, LibraryImportUnmatchedFile, RecordedRequest } from './api-stubs.js'

// The server's job event service, as a stub: the Library Import scans it holds, answered through the
// commands and queries the app posts (POST job-events/commands and job-events/queries), and told to
// every routed page as SignalR events. The test moves a scan with the controls below; the server pushes
// the event, as the real one does. Every page of a test talks to the same server, each with its own hub.

type ServerStatus =
  | 'Queued'
  | 'Processing'
  | 'Completed'
  | 'Failed'
  | 'Canceled'
  | 'Replaced'
  | 'Expired'

/** The job a queued or joined scan waits for, as the server names it. */
export type ScanBlocker = { rootFolderPath: string; startedAt: string }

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
  /**
   * The job is the page's own, but another job (of any folder) is active ahead of it: the start answers
   * `queued` with this blocker, until `run`.
   */
  queuedBehind?: ScanBlocker
  /** The start's answer is held back until this settles: the page may leave Library Import meanwhile. */
  holdStartUntil?: Promise<unknown>
  /** The server refuses the start with this code and message (the folder cannot be scanned, ...). */
  refuseStartWith?: { statusCode: number; code: string; message: string }
  /** The cancel's answer is held back until this settles: the page's cancel is on its way meanwhile. */
  holdCancelUntil?: Promise<unknown>
  /** The scan ends at once with these items, as soon as it is started. */
  finishAtStartWith?: LibraryImportUnmatchedFile[]
}

type Scan = {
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
  eventId: string | null
  // Completed on the server with nobody told: its events say it runs until a page asks
  unseenEnd?: { items: LibraryImportUnmatchedFile[] }
  held: boolean
  options: LibraryImportScanJobOptions
}

const ELSEWHERE: Actor = { browserId: 'browser-elsewhere', sessionId: 'tab-elsewhere' }
const SAME_BROWSER_OTHER_TAB_SESSION = 'tab-another-tab'
const ELSEWHERE_BLOCKER: ScanBlocker = {
  rootFolderPath: '/another-browser',
  startedAt: '2026-01-01T00:00:00Z',
}
const DEFAULT_FAILURE_REASON = 'scan-failed'
const RESULTS_KEPT_MS = 3_600_000
const EVENT_REPLAY_LIMIT = 300
const JOB_TYPE = 'UnmatchedScan'
const isActive = (status: ServerStatus) => status === 'Queued' || status === 'Processing'
const aliasOf = (base: string, scan: Scan) => (scan.name ? `${base}-${scan.name}` : base)
const sameActor = (left: Actor | null, right: Actor | null) =>
  !!left && !!right && left.browserId === right.browserId && left.sessionId === right.sessionId

type Note = (alias: string, request: RecordedRequest, reply: ApiReply) => void
const unreachableReply: ApiReply = { statusCode: 503, body: { message: 'Service unavailable' } }

export class JobEventServer {
  private boot = Date.now()
  private count = 0
  private readonly scans: Scan[] = []
  private readonly pending: Scan[] = []
  private readonly hubs = new Set<EventPusher>()
  private readonly buffer: Array<{ eventId: string; envelope: unknown }> = []
  /** What each folder's saved results say, and the folders whose saved results the server dropped. */
  readonly saved = new Map<
    number,
    { items: LibraryImportUnmatchedFile[]; lastScannedAt: string; warnings?: string[] }
  >()
  readonly savedResultsDropped = new Set<number>()
  readonly paths = new Map<number, string>()
  /** The alias a folder's saved results are recorded under. */
  readonly savedAliases = new Map<number, string>()
  /** The server does not answer: every command and query fails. */
  unreachable = false
  /** The commands that reached the server, answered or not (a request to an unreachable one counts). */
  commandsReceived = 0
  /** The ids of scans the page failed that the server never started: a start of one is refused. */
  private readonly failedBeforeStart = new Set<string>()
  /** The page's own browser, as the first command of a page says it. */
  private ownBrowserId: string | null = null

  constructor(private readonly note: Note) {}

  attach(pusher: EventPusher) {
    this.hubs.add(pusher)
  }

  // ─── Scans the test stubs ────────────────────────────────────────────────

  async addScan(
    rootFolderId: number,
    name: string,
    options: LibraryImportScanJobOptions = {},
  ): Promise<LibraryImportScanJob> {
    const elsewhere = !!options.startedElsewhere
    const scan: Scan = {
      id: elsewhere ? `started-elsewhere-${name}` : '',
      rootFolderId,
      name,
      status: options.queuedBehind ? 'Queued' : 'Processing',
      items: [],
      blockedBy: options.queuedBehind,
      enqueuedAt: new Date().toISOString(),
      origin: ELSEWHERE,
      joinedBy: [],
      acknowledgedBy: null,
      lastChangeBy: null,
      eventId: null,
      held: elsewhere,
      options,
    }
    if (elsewhere) {
      this.created(scan)
      this.scans.push(scan)
      await this.emit(scan, null, 'changed')
    } else this.pending.push(scan)
    return this.controls(scan)
  }

  private controls(scan: Scan): LibraryImportScanJob {
    const change = (apply: () => void, actor: Actor | null, kind: 'changed' | 'complete') => {
      apply()
      scan.lastChangeBy = actor
      return this.emit(scan, actor, kind)
    }
    return {
      id: () => scan.id || null,
      finish: (items, options = {}) => {
        void change(
          () => {
            this.savedResultsDropped.delete(scan.rootFolderId)
            Object.assign(scan, {
              status: 'Completed',
              items,
              warnings: options.warnings,
              completedAt: new Date().toISOString(),
              expiresAt: options.expiresAt ?? new Date(Date.now() + RESULTS_KEPT_MS).toISOString(),
            })
          },
          null,
          'complete',
        )
      },
      fail: (error, errorReason = DEFAULT_FAILURE_REASON) => {
        void change(
          () => Object.assign(scan, { status: 'Failed', error, errorReason }),
          null,
          'complete',
        )
      },
      forget: () => {
        const at = this.scans.indexOf(scan)
        if (at >= 0) this.scans.splice(at, 1)
      },
      cancel: () => {
        void change(() => Object.assign(scan, { status: 'Canceled' }), ELSEWHERE, 'complete')
      },
      cancelFromAnotherTab: () => {
        const tab = {
          browserId: this.ownBrowserId ?? '',
          sessionId: SAME_BROWSER_OTHER_TAB_SESSION,
        }
        void change(() => Object.assign(scan, { status: 'Canceled' }), tab, 'complete')
      },
      finishUnseen: (items) => {
        scan.unseenEnd = { items }
      },
      run: () => {
        void change(
          () =>
            Object.assign(scan, {
              status: 'Processing',
              blockedBy: undefined,
              settledAutomatically: !scan.acknowledgedBy,
            }),
          null,
          'changed',
        )
      },
      replace: (replacedBy) => {
        void change(() => Object.assign(scan, { status: 'Replaced', replacedBy }), null, 'changed')
      },
      expire: () => {
        void change(() => Object.assign(scan, { status: 'Expired' }), null, 'changed')
      },
    }
  }

  // ─── Events ──────────────────────────────────────────────────────────────

  private nextEventId() {
    return `${this.boot}-${this.count++}`
  }

  private envelope(scan: Scan, triggeredBy: Actor | null) {
    const ended = !isActive(scan.status)
    return {
      jobType: JOB_TYPE,
      jobExternalId: scan.id,
      eventId: scan.eventId,
      triggeredBy,
      origin: scan.origin,
      lastChangeBy: scan.lastChangeBy,
      payload: {
        status: scan.status,
        rootFolderPath: this.paths.get(scan.rootFolderId) ?? '',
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
        ended,
      },
    }
  }

  private async emit(scan: Scan, triggeredBy: Actor | null, kind: 'changed' | 'complete') {
    scan.eventId = this.nextEventId()
    const envelope = this.envelope(scan, triggeredBy)
    this.buffer.push({ eventId: scan.eventId, envelope })
    const name = kind === 'complete' ? 'UnmatchedScanComplete' : 'UnmatchedScanJobChanged'
    for (const hub of this.hubs) await hub.push(name, envelope)
  }

  // A scan the server just created: the folder's ended scans are replaced, its saved results dropped
  private created(scan: Scan) {
    scan.eventId = null
    for (const other of this.scans) {
      // A scan another browser ran is replaced by none of this page's starts
      if (other === scan || other.rootFolderId !== scan.rootFolderId || !other.held) continue
      if (other.options.startedElsewhere) continue
      if (['Completed', 'Failed', 'Canceled'].includes(other.status)) {
        other.status = 'Replaced'
        other.replacedBy = scan.id
        void this.emit(other, null, 'changed')
      }
    }
    this.savedResultsDropped.add(scan.rootFolderId)
  }

  // ─── Commands and queries ────────────────────────────────────────────────

  private scanOf(id: string) {
    return this.scans.find((scan) => scan.id === id)
  }

  private answer(scan: Scan, extra: Record<string, unknown> = {}) {
    return {
      jobExternalId: scan.id,
      status: scan.status,
      eventId: scan.eventId,
      origin: scan.origin,
      joinedBy: scan.joinedBy,
      acknowledgedBy: scan.acknowledgedBy,
      lastChangeBy: scan.lastChangeBy,
      ...extra,
    }
  }

  async command(request: RecordedRequest): Promise<ApiReply> {
    this.commandsReceived++
    if (this.unreachable) return unreachableReply
    const { command, payload, browserId, sessionId } = request.body as {
      command: string
      payload: { jobExternalId?: string; rootFolderId?: number; reason?: string }
      browserId: string
      sessionId: string
    }
    this.ownBrowserId = browserId
    const actor: Actor = { browserId, sessionId }
    const id = payload.jobExternalId ?? ''
    if (command === 'start') return this.start(request, actor, payload.rootFolderId!, id)
    const scan = this.scanOf(id)
    if (!scan && command === 'fail') return this.failUnknown(request, id)
    if (!scan) return { statusCode: 404, body: { code: 'job_not_found', message: 'Not found' } }
    if (command === 'cancel') {
      this.note(aliasOf('cancelLibraryImportScan', scan), request, {})
      // The server's work, event included, comes with its answer: a held answer holds both back
      if (scan.options.holdCancelUntil) await scan.options.holdCancelUntil
      if (scan.unseenEnd) {
        // The scan had completed just before: the cancel changes nothing, and the end is told now
        Object.assign(scan, { status: 'Completed', items: scan.unseenEnd.items })
        scan.unseenEnd = undefined
        scan.completedAt = new Date().toISOString()
        scan.lastChangeBy = null
        await this.emit(scan, null, 'complete')
      } else if (isActive(scan.status)) {
        scan.status = 'Canceled'
        scan.lastChangeBy = actor
        await this.emit(scan, actor, 'complete')
      }
      return { body: this.answer(scan) }
    }
    if (command === 'fail') {
      this.note(aliasOf('failLibraryImportScan', scan), request, {})
      if (isActive(scan.status)) {
        Object.assign(scan, { status: 'Failed', errorReason: payload.reason })
        scan.lastChangeBy = actor
        await this.emit(scan, actor, 'complete')
      }
      return { body: this.answer(scan) }
    }
    if (command === 'acknowledge') {
      this.note(aliasOf('acknowledgeLibraryImportScan', scan), request, {})
      if (!scan.acknowledgedBy) {
        scan.acknowledgedBy = actor
        scan.lastChangeBy = actor
        await this.emit(scan, actor, 'changed')
      }
      return { body: this.answer(scan, { acknowledgement: 'recorded' }) }
    }
    return { statusCode: 400, body: { code: 'unknown_command' } }
  }

  // The page gave up on a start the server never got: the server keeps the id failed, whichever scan
  // the test stubbed for it, and refuses a start of it that comes later
  private failUnknown(request: RecordedRequest, id: string): ApiReply {
    const stub = this.pending[0]
    if (stub) this.note(aliasOf('failLibraryImportScan', stub), request, {})
    this.failedBeforeStart.add(id)
    return { body: { jobExternalId: id, status: 'Failed' } }
  }

  private async start(request: RecordedRequest, actor: Actor, rootFolderId: number, sent: string) {
    // The scan of the folder another browser started: the start joins it
    const joined = this.scans.find(
      (scan) =>
        scan.rootFolderId === rootFolderId &&
        scan.held &&
        isActive(scan.status) &&
        scan.options.startedElsewhere,
    )
    if (joined) {
      this.note(aliasOf('startLibraryImportScan', joined), request, {})
      if (!joined.joinedBy.some((who) => sameActor(who, actor))) {
        joined.joinedBy = [...joined.joinedBy, actor]
        joined.lastChangeBy = actor
        await this.emit(joined, actor, 'changed')
      }
      return {
        body: this.answer(joined, {
          outcome: 'joined',
          blockedBy: joined.blockedBy ?? ELSEWHERE_BLOCKER,
        }),
      }
    }
    if (this.failedBeforeStart.has(sent))
      return { statusCode: 409, body: { code: 'job_ended', message: 'This scan already ended' } }
    let scan = this.scanOf(sent)
    if (!scan) {
      const at = this.pending.findIndex((candidate) => candidate.rootFolderId === rootFolderId)
      scan = at >= 0 ? this.pending.splice(at, 1)[0] : undefined
      if (!scan)
        return { statusCode: 404, body: { code: 'root_folder_not_found', message: 'No stub' } }
      scan.id = sent
      scan.origin = actor
    }
    const refusal = scan.options.refuseStartWith
    if (refusal) {
      this.pending.unshift(scan)
      return {
        statusCode: refusal.statusCode,
        body: { code: refusal.code, message: refusal.message },
      }
    }
    this.note(aliasOf('startLibraryImportScan', scan), request, {})
    if (!scan.held) {
      scan.held = true
      this.scans.push(scan)
      this.created(scan)
      await this.emit(scan, actor, 'changed')
    }
    const finishWith = scan.options.finishAtStartWith
    if (finishWith && scan.status !== 'Completed') {
      Object.assign(scan, {
        status: 'Completed',
        items: finishWith,
        completedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + RESULTS_KEPT_MS).toISOString(),
      })
      this.savedResultsDropped.delete(scan.rootFolderId)
      await this.emit(scan, null, 'complete')
    }
    return {
      heldUntil: scan.options.holdStartUntil,
      body: this.answer(scan, {
        outcome: scan.status === 'Queued' ? 'queued' : 'started',
        blockedBy: scan.status === 'Queued' ? (scan.blockedBy ?? null) : null,
      }),
    }
  }

  query(request: RecordedRequest): ApiReply {
    if (this.unreachable) return unreachableReply
    const { query, payload } = request.body as {
      query: string
      payload: {
        jobExternalId?: string
        rootFolderId?: number
        ranges?: Array<{ after: string; until?: string }>
      }
    }
    if (query === 'list') {
      this.note('getLibraryImportScanJobs', request, {})
      return { body: this.list() }
    }
    if (query === 'latest')
      return {
        body: {
          latestEventIds: { [JOB_TYPE]: this.latestEventId() },
          bootTimestamp: this.boot,
          eventReplayLimit: EVENT_REPLAY_LIMIT,
        },
      }
    if (query === 'results') return this.results(request, payload.jobExternalId ?? '')
    if (query === 'folderResults') return this.folderResults(request, payload.rootFolderId!)
    if (query === 'replay') return this.replay(payload.ranges ?? [])
    return { statusCode: 400, body: { code: 'unknown_query' } }
  }

  private latestEventId() {
    return this.buffer.at(-1)?.eventId ?? null
  }

  private list() {
    const jobs = this.scans
      .filter((scan) => scan.held && scan.status !== 'Replaced' && scan.status !== 'Expired')
      .map((scan) => ({
        jobExternalId: scan.id,
        rootFolderPath: this.paths.get(scan.rootFolderId) ?? '',
        status: scan.status,
        enqueuedAt: scan.enqueuedAt,
        ...(scan.completedAt ? { completedAt: scan.completedAt } : {}),
        ...(scan.expiresAt ? { expiresAt: scan.expiresAt } : {}),
        ...(scan.status === 'Completed' ? { itemCount: scan.items.length } : {}),
        ...(scan.status === 'Failed'
          ? { errorReason: scan.errorReason ?? DEFAULT_FAILURE_REASON }
          : {}),
        ...(scan.status === 'Queued' && scan.blockedBy ? { blockedBy: scan.blockedBy } : {}),
        eventId: scan.eventId,
        origin: scan.origin,
        joinedBy: scan.joinedBy,
        acknowledgedBy: scan.acknowledgedBy,
        lastChangeBy: scan.lastChangeBy,
      }))
      .reverse()
    return {
      jobs,
      latestEventId: this.latestEventId(),
      bootTimestamp: this.boot,
      eventReplayLimit: EVENT_REPLAY_LIMIT,
    }
  }

  private results(request: RecordedRequest, id: string): ApiReply {
    const scan = this.scanOf(id)
    if (!scan) return { statusCode: 404, body: { code: 'job_not_found' } }
    this.note(aliasOf('getLibraryImportScanResults', scan), request, {})
    if (scan.status === 'Replaced' || scan.status === 'Expired')
      return { body: { status: scan.status, replacedBy: scan.replacedBy, items: [] } }
    return {
      body: {
        status: scan.status,
        error: scan.error ?? null,
        errorReason: scan.status === 'Failed' ? (scan.errorReason ?? DEFAULT_FAILURE_REASON) : null,
        enqueuedAt: scan.enqueuedAt,
        completedAt: scan.completedAt ?? null,
        expiresAt: scan.expiresAt ?? null,
        warnings: scan.warnings ?? [],
        items: scan.items,
      },
    }
  }

  private folderResults(request: RecordedRequest, rootFolderId: number): ApiReply {
    this.note(this.savedAliases.get(rootFolderId) ?? `saved-${rootFolderId}`, request, {})
    const saved = this.saved.get(rootFolderId)
    if (!saved || this.savedResultsDropped.has(rootFolderId))
      return { body: { rootFolderId, items: [], lastScannedAt: null, warnings: [] } }
    return { body: { rootFolderId, ...saved, warnings: saved.warnings ?? [] } }
  }

  private replay(ranges: Array<{ after: string; until?: string }>): ApiReply {
    const countOf = (eventId: string) => Number(eventId.split('-')[1])
    const events = this.buffer.filter(({ eventId }) =>
      ranges.some(
        (range) =>
          countOf(eventId) > countOf(range.after) &&
          (range.until === undefined || countOf(eventId) < countOf(range.until)),
      ),
    )
    return { body: { events: events.map(({ envelope }) => envelope) } }
  }

  /** The server restarted: it holds no scan, and every page's connection drops. */
  async restart() {
    this.scans.length = 0
    this.buffer.length = 0
    this.count = 0
    this.boot += 1
    for (const hub of this.hubs) await hub.drop()
  }
}
