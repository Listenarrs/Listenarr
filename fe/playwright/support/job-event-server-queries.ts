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
import type { ApiReply, RecordedRequest } from './api-stubs.js'
import { askedIdsOf, replayRefusal, replayStatusOf } from './job-event-server-rules.js'
import {
  DEFAULT_FAILURE_REASON,
  JOB_TYPE,
  aliasOf,
  replayedEvents,
  unreachableReply,
} from './job-event-server-model.js'

import { JobEventServerState } from './job-event-server-state.js'

// The queries the app posts to the server stub (POST job-events/queries), answered from what it holds

export class JobEventServerQueries extends JobEventServerState {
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
      // As the server, from the ids alone: ranges it takes, ids of this boot that exist, and no more events
      // than the limit it announces
      const code = replayRefusal(
        payload.ranges,
        this.boot,
        this.count - 1,
        this.eventReplayLimit,
        this.count - this.buffer.length,
      )
      if (code) return { statusCode: replayStatusOf(code), body: { code, message: 'No replay' } }
      const replayed = replayedEvents(this.buffer, payload.ranges ?? [])
      if (replayed.lost)
        return {
          statusCode: replayStatusOf('events_unavailable'),
          body: { code: 'events_unavailable', message: 'No replay' },
        }
      return { body: { events: replayed.events } }
    }
    return { statusCode: 400, body: { code: 'unknown_query' } }
  }

  protected list() {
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
      latestEventId:
        this.frozenListedLatest === undefined ? this.latestEventId() : this.frozenListedLatest,
      bootTimestamp: this.boot,
      eventReplayLimit: this.eventReplayLimit,
    }
  }

  protected results(request: RecordedRequest, id: string): ApiReply {
    const scan = this.scanOf(id)
    if (!scan) {
      // The record of an id that gave up before its scan started, or gave up its joined scan
      const record = this.recordedBeforeStart.get(id)
      if (!record) return { statusCode: 404, body: { code: 'job_not_found' } }
      return {
        body: {
          ...askedIdsOf(id, record.scanId ?? id),
          status: record.status,
          errorReason: record.errorReason,
          items: [],
        },
      }
    }
    this.note(aliasOf('getLibraryImportScanResults', scan), request, {})
    const asked = askedIdsOf(id, scan.id)
    if (scan.status === 'Replaced' || scan.status === 'Expired')
      return { body: { ...asked, status: scan.status, replacedBy: scan.replacedBy, items: [] } }
    return {
      body: {
        ...asked,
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

  protected folderResults(request: RecordedRequest, rootFolderId: number): ApiReply {
    this.note(this.savedAliases.get(rootFolderId) ?? `saved-${rootFolderId}`, request, {})
    const saved = this.saved.get(rootFolderId)
    if (!saved || this.savedResultsDropped.has(rootFolderId))
      return { body: { rootFolderId, items: [], lastScannedAt: null, warnings: [] } }
    return { body: { rootFolderId, ...saved, warnings: saved.warnings ?? [] } }
  }

  /** The server restarted: it holds no scan, and every page's connection drops. */
  async restart() {
    this.scans.length = 0
    this.recordedBeforeStart.clear()
    this.buffer.length = 0
    this.count = 0
    this.boot += 1
    for (const hub of this.hubs) await hub.drop()
  }
}
