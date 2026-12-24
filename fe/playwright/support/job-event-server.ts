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
import { JobEventServerQueries } from './job-event-server-queries.js'
import type { ApiReply, RecordedRequest } from './api-stubs.js'
import {
  FAIL_REASON_OF_PAGE,
  commandRefusal,
  askedIdsOf,
  endedScanReply,
  jobEndedReply,
  jobIdConflictReply,
} from './job-event-server-rules.js'
import {
  cancelScanUnseen,
  DEFAULT_FAILURE_REASON,
  ELSEWHERE,
  ELSEWHERE_BLOCKER,
  RESULTS_KEPT_MS,
  SAME_BROWSER_OTHER_TAB_SESSION,
  aliasOf,
  isActive,
  jobEventEnvelope,
  MAX_JOINED_IDS,
  REPLAY_BUFFER_SIZE,
  sameActor,
  unreachableReply,
  type Actor,
  type LibraryImportScanJob,
  type LibraryImportScanJobOptions,
  type Scan,
  replaceScan,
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

export class JobEventServer extends JobEventServerQueries {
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
      origin: options.startedBy ?? ELSEWHERE,
      joinedBy: [],
      acknowledgedBy: options.acknowledgedBy ?? null,
      lastChangeBy: null,
      eventId: null,
      held: elsewhere,
      joinedIds: new Set(),
      options,
    }
    if (elsewhere) {
      this.created(scan)
      this.scans.push(scan)
      await this.emit(scan, null, 'changed')
    } else this.pending.push(scan)
    return this.controls(scan)
  }

  protected controls(scan: Scan): LibraryImportScanJob {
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
      cancelUnseen: () => cancelScanUnseen(scan),
      finishUnseen: (items) => void Object.assign(scan, { unseenEnd: { items } }),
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
        void change(() => replaceScan(scan, replacedBy), null, 'changed')
      },
      expire: () => {
        void change(() => Object.assign(scan, { status: 'Expired' }), null, 'changed')
      },
    }
  }

  // ─── Events ──────────────────────────────────────────────────────────────

  protected nextEventId() {
    return `${this.boot}-${this.count++}`
  }

  protected async emit(scan: Scan, triggeredBy: Actor | null, kind: 'changed' | 'complete') {
    scan.eventId = this.nextEventId()
    const envelope = jobEventEnvelope(scan, triggeredBy, this.paths.get(scan.rootFolderId) ?? '')
    this.buffer.push({ eventId: scan.eventId, envelope, lost: false })
    // The buffer holds the last events only, as the server's replay buffer does
    if (this.buffer.length > REPLAY_BUFFER_SIZE) this.buffer.shift()
    const name = kind === 'complete' ? 'UnmatchedScanComplete' : 'UnmatchedScanJobChanged'
    // One after another, in the order the events were made, whatever a page takes to be told: a page
    // whose socket closed is left out, the others go on
    // Who is muted is decided now, as the event is made, not when its turn to be told comes
    const mutedNow = new Set(this.muted)
    const told = this.pushes.then(async () => {
      for (const hub of this.hubs) {
        if (mutedNow.has(hub)) continue
        try {
          await hub.push(name, envelope)
        } catch {
          // The page is gone: it is told nothing
        }
      }
    })
    this.pushes = told
    await told
  }

  // A scan the server just created: the folder's ended scans are replaced, its saved results dropped
  protected created(scan: Scan) {
    scan.eventId = null
    for (const other of this.scans) {
      // A scan another browser ran is replaced by none of this page's starts
      if (other === scan || other.rootFolderId !== scan.rootFolderId || !other.held) continue
      if (other.options.startedElsewhere) continue
      if (['Completed', 'Failed', 'Canceled'].includes(other.status)) {
        replaceScan(other, scan.id)
        void this.emit(other, null, 'changed')
      }
    }
    this.savedResultsDropped.add(scan.rootFolderId)
  }

  // ─── Commands and queries ────────────────────────────────────────────────

  protected answer(scan: Scan, ...extras: Array<Record<string, unknown>>) {
    return {
      jobExternalId: scan.id,
      status: scan.status,
      eventId: scan.eventId,
      origin: scan.origin,
      joinedBy: scan.joinedBy,
      acknowledgedBy: scan.acknowledgedBy,
      lastChangeBy: scan.lastChangeBy,
      ...Object.assign({}, ...extras),
    }
  }

  async command(request: RecordedRequest): Promise<ApiReply> {
    return this.countedWork(() => this.commandInner(request))
  }

  protected async commandInner(request: RecordedRequest): Promise<ApiReply> {
    this.commandsReceived++
    if (this.unreachable) return unreachableReply
    const refusal = commandRefusal(request.body)
    if (refusal) return refusal
    const { command, payload, browserId, sessionId } = request.body as {
      command: string
      payload: { jobExternalId?: string; rootFolderId?: number; reason?: string }
      browserId: string
      sessionId: string
    }
    this.ownBrowserId = browserId
    // The server keeps the ids as it writes a UUID: in lower case
    const actor: Actor = { browserId: browserId.toLowerCase(), sessionId: sessionId.toLowerCase() }
    const id = payload.jobExternalId ?? ''
    if (command === 'start') return this.start(request, actor, payload.rootFolderId!, id)
    const scan = this.scanOf(id)
    if (!scan && command === 'acknowledge') return this.acknowledgeUnknown(id)
    if (!scan) return this.stopUnknown(request, command === 'fail' ? 'Failed' : 'Canceled', id)
    if (command === 'cancel') {
      this.note(aliasOf('cancelLibraryImportScan', scan), request, {})
      // The server's work, event included, comes with its answer: a held answer holds both back
      await this.held(scan.options.holdCancelUntil, request.source)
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
      return { body: this.answer(scan, askedIdsOf(id, scan.id)) }
    }
    if (command === 'fail') {
      this.note(aliasOf('failLibraryImportScan', scan), request, {})
      // Only the browser and tab that started the scan, or one that joined it, may fail it
      const participant = [scan.origin, ...scan.joinedBy].some((who) => sameActor(who, actor))
      if (isActive(scan.status) && !participant)
        return {
          statusCode: 403,
          body: {
            code: 'not_a_participant',
            message: 'Only a browser that started or joined this scan can fail it.',
          },
        }
      if (isActive(scan.status) && scan.id !== id) {
        // An id a joining start led to: the tab gives up its own start, not the scan others share. The id
        // is recorded as Failed naming the scan, which runs on, and no event is sent (rev 26)
        scan.joinedIds.delete(id)
        this.recordedBeforeStart.set(id, {
          status: 'Failed',
          errorReason: payload.reason ?? null,
          scanId: scan.id,
        })
        return { body: this.answer(scan, askedIdsOf(id, scan.id), { status: 'Failed' }) }
      }
      if (isActive(scan.status)) {
        Object.assign(scan, { status: 'Failed', errorReason: payload.reason })
        scan.lastChangeBy = actor
        await this.emit(scan, actor, 'complete')
      }
      return { body: this.answer(scan) }
    }
    if (command === 'acknowledge') {
      this.note(aliasOf('acknowledgeLibraryImportScan', scan), request, {})
      // The first answer stands, from whichever browser or tab gave it; a scan that is over waits for nobody
      let acknowledgement = 'notWaiting'
      if (isActive(scan.status)) {
        acknowledgement = scan.acknowledgedBy ? 'alreadyRecorded' : 'recorded'
        if (!scan.acknowledgedBy) {
          scan.acknowledgedBy = actor
          scan.lastChangeBy = actor
          await this.emit(scan, actor, 'changed')
        }
      }
      return { body: this.answer(scan, askedIdsOf(id, scan.id), { acknowledgement }) }
    }
    return { statusCode: 400, body: { code: 'unknown_command' } }
  }

  // A cancel or a fail of an id the server knows nothing of (its start never arrived) is recorded, and answers
  // its status: a start of that id that comes later is refused as ended. An id already recorded keeps its end
  protected stopUnknown(
    request: RecordedRequest,
    status: 'Canceled' | 'Failed',
    id: string,
  ): ApiReply {
    const stub = this.pending[0]
    if (stub)
      this.note(
        aliasOf(status === 'Failed' ? 'failLibraryImportScan' : 'cancelLibraryImportScan', stub),
        request,
        {},
      )
    const recorded = this.recordedBeforeStart.get(id) ?? {
      status,
      errorReason: status === 'Failed' ? FAIL_REASON_OF_PAGE : null,
    }
    this.recordedBeforeStart.set(id, recorded)
    return { body: { jobExternalId: id, status: recorded.status } }
  }

  // An id with a record waits for nobody; an id nothing is known of is not found
  protected acknowledgeUnknown(id: string): ApiReply {
    if (this.recordedBeforeStart.has(id))
      return { body: { jobExternalId: id, status: 'Canceled', acknowledgement: 'notWaiting' } }
    return { statusCode: 404, body: { code: 'job_not_found', message: 'Scan job not found' } }
  }

  protected joinedAnswer(joined: Scan) {
    return {
      body: this.answer(joined, {
        outcome: 'joined',
        blockedBy: joined.blockedBy ?? ELSEWHERE_BLOCKER,
      }),
    }
  }

  // By what the server knows of the id and whether this is a resend (UnmatchedScanQueueService.EnqueueAsync)
  protected async start(
    request: RecordedRequest,
    actor: Actor,
    rootFolderId: number,
    sent: string,
  ) {
    const resend = (request.body as { resend?: boolean }).resend === true
    const known = this.scanOf(sent)
    if (known) {
      // The id of a scan the server holds, its own or the one a joining start left
      if (known.rootFolderId !== rootFolderId)
        return jobIdConflictReply('This job external id is already used for another root folder.')
      if (!isActive(known.status)) {
        this.note(aliasOf('startLibraryImportScan', known), request, {})
        return endedScanReply(known, sent, resend)
      }
      if (known.id !== sent) {
        this.note(aliasOf('startLibraryImportScan', known), request, {})
        return this.joinedAnswer(known)
      }
    } else {
      // Canceled or failed before its start arrived: that stands, nothing is started
      const recorded = this.recordedBeforeStart.get(sent)
      if (recorded) return jobEndedReply(sent, { ...recorded, id: recorded.scanId })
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
        // Past the cap the join is answered, and neither its id nor its tab is kept
        const kept = joined.joinedIds.size < MAX_JOINED_IDS
        if (kept) joined.joinedIds.add(sent)
        if (kept && !joined.joinedBy.some((who) => sameActor(who, actor))) {
          joined.joinedBy = [...joined.joinedBy, actor]
          joined.lastChangeBy = actor
          await this.emit(joined, actor, 'changed')
        }
        if (joined.options.loseFirstStartAnswer && !joined.startAnswerLost) {
          joined.startAnswerLost = true
          return unreachableReply
        }
        return this.joinedAnswer(joined)
      }
    }
    let scan = known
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
    const body = this.answer(scan, {
      outcome: scan.status === 'Queued' ? 'queued' : 'started',
      blockedBy: scan.status === 'Queued' ? (scan.blockedBy ?? null) : null,
    })
    // Held like a cancel's answer: the page's request stays open, and the server is idle meanwhile
    await this.held(scan.options.holdStartUntil, request.source)
    return { body }
  }
}
