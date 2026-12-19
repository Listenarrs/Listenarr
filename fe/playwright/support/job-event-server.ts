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
import {
  DEFAULT_FAILURE_REASON,
  ELSEWHERE,
  ELSEWHERE_BLOCKER,
  EVENT_REPLAY_LIMIT,
  JOB_TYPE,
  RESULTS_KEPT_MS,
  SAME_BROWSER_OTHER_TAB_SESSION,
  aliasOf,
  isActive,
  jobEventEnvelope,
  replayedEvents,
  sameActor,
  unreachableReply,
  type Actor,
  type EventPusher,
  type LibraryImportScanJob,
  type LibraryImportScanJobOptions,
  type Note,
  type Scan,
} from './job-event-server-model.js'

export type {
  ScanBlocker,
  Actor,
  EventPusher,
  LibraryImportScanJob,
  LibraryImportScanJobOptions,
} from './job-event-server-model.js'

// The server's job event service, as a stub: the Library Import scans it holds, answered through the
// commands and queries the app posts (POST job-events/commands and job-events/queries), and told to
// every routed page as SignalR events. The test moves a scan with the controls below; the server pushes
// the event, as the real one does. Every page of a test talks to the same server, each with its own hub.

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
  /** The list of the scans fails (the other queries answer): a page cannot resync. */
  listFailing = false
  /** How many events a page may miss and still replay them: the limit the server announces. */
  eventReplayLimit = EVENT_REPLAY_LIMIT
  /** The code the server refuses a replay with (events_unavailable, ...), or null when it replays. */
  replayRefusedWith: string | null = null
  /** The hubs that are told nothing: their page misses the events (the buffer still holds them). */
  private readonly muted = new Set<EventPusher>()
  /** The commands that reached the server, answered or not (a request to an unreachable one counts). */
  commandsReceived = 0
  /** The ids of scans the page failed that the server never started: a start of one is refused. */
  private readonly failedBeforeStart = new Set<string>()
  /** The page's own browser, as the first command of a page says it. */
  private ownBrowserId: string | null = null

  constructor(private readonly note: Note) {}

  /** The events the server has sent so far (the controls send theirs a moment after they are called). */
  get eventCount() {
    return this.buffer.length
  }

  /** Stops telling a page's hub the events: the page misses them, as in a frozen or disconnected tab. */
  mute(pusher: EventPusher) {
    this.muted.add(pusher)
  }

  unmute(pusher: EventPusher) {
    this.muted.delete(pusher)
  }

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

  private async emit(scan: Scan, triggeredBy: Actor | null, kind: 'changed' | 'complete') {
    scan.eventId = this.nextEventId()
    const envelope = jobEventEnvelope(scan, triggeredBy, this.paths.get(scan.rootFolderId) ?? '')
    this.buffer.push({ eventId: scan.eventId, envelope })
    const name = kind === 'complete' ? 'UnmatchedScanComplete' : 'UnmatchedScanJobChanged'
    for (const hub of this.hubs) if (!this.muted.has(hub)) await hub.push(name, envelope)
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
      if (this.listFailing) {
        // A refusal the page does not send again by itself: each try of a resync is one request
        this.note('getLibraryImportScanJobsRefused', request, {})
        return { statusCode: 400, body: { code: 'list_failed', message: 'The list failed' } }
      }
      this.note('getLibraryImportScanJobs', request, {})
      return { body: this.list() }
    }
    if (query === 'latest')
      return {
        body: {
          latestEventIds: { [JOB_TYPE]: this.latestEventId() },
          bootTimestamp: this.boot,
          eventReplayLimit: this.eventReplayLimit,
        },
      }
    if (query === 'results') return this.results(request, payload.jobExternalId ?? '')
    if (query === 'folderResults') return this.folderResults(request, payload.rootFolderId!)
    if (query === 'replay') {
      this.note('replayJobEvents', request, {})
      if (this.replayRefusedWith)
        return { statusCode: 410, body: { code: this.replayRefusedWith, message: 'No replay' } }
      return { body: replayedEvents(this.buffer, payload.ranges ?? []) }
    }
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
      eventReplayLimit: this.eventReplayLimit,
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

  /** The server restarted: it holds no scan, and every page's connection drops. */
  async restart() {
    this.scans.length = 0
    this.buffer.length = 0
    this.count = 0
    this.boot += 1
    for (const hub of this.hubs) await hub.drop()
  }
}
