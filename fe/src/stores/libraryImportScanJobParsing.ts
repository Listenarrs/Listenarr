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
import { keepEnd } from '@/stores/libraryImportScanJobEnd'
import type { FolderRef, ScanJob, ScanJobStatus } from '@/stores/libraryImportScanJobs'
import { parseJobEventId } from '@/services/jobEvents/jobEventId'
import { SCAN_SERVER_RESTARTED } from '@/utils/libraryImportScanFailure'
import type { JobEventEnvelope, JobEventOrigin } from '@/services/jobEvents/jobEventTypes'

// How the server's words about a Library Import scan (its list, its events, its answers) become the
// page's scans: pure functions, no state

// The server's status words, as the page names them
export const STATUS_OF_SERVER: Record<string, ScanJobStatus> = {
  Queued: 'queued',
  Processing: 'running',
  Completed: 'done',
  Failed: 'failed',
  Canceled: 'canceled',
  Replaced: 'replaced',
  Expired: 'expired',
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

export const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null)
export const numberOf = (value: unknown): number | null =>
  typeof value === 'number' ? value : null

export function originsOf(value: unknown): JobEventOrigin[] {
  return Array.isArray(value) ? (value as JobEventOrigin[]) : []
}

// What the server says of the job ahead when it ended but its worker is still inside it
const ENDED_BLOCKER_STATUS: Record<string, 'canceled' | 'failed'> = {
  Canceled: 'canceled',
  Failed: 'failed',
}

export function blockerOf(value: unknown): ScanJob['blockedBy'] {
  if (!isObject(value)) return null
  const rootFolderPath = textOf(value.rootFolderPath)
  const startedAt = textOf(value.startedAt)
  if (!rootFolderPath || !startedAt) return null
  const endedAs = ENDED_BLOCKER_STATUS[textOf(value.status) ?? '']
  return endedAs ? { rootFolderPath, startedAt, endedAs } : { rootFolderPath, startedAt }
}

// A scan as the server's list describes it (also what a resync replaces the state with)
export function scanJobOfListed(
  listed: Record<string, unknown>,
  folderOfPath: (path: string) => FolderRef | null,
  now: number,
): ScanJob | null {
  const rootFolderPath = textOf(listed.rootFolderPath)
  const folder = rootFolderPath ? folderOfPath(rootFolderPath) : null
  const status = STATUS_OF_SERVER[textOf(listed.status) ?? '']
  const jobExternalId = textOf(listed.jobExternalId)
  if (!folder || !status || !jobExternalId) return null
  return {
    jobExternalId,
    rootFolderId: folder.id,
    rootFolderPath: folder.path,
    status,
    startedAt: textOf(listed.enqueuedAt) ?? new Date(now).toISOString(),
    finishedAt: textOf(listed.completedAt),
    itemCount: numberOf(listed.itemCount),
    warningCount: null,
    error: null,
    errorReason: textOf(listed.errorReason),
    replacedBy: null,
    blockedBy: blockerOf(listed.blockedBy),
    waitedBehind: null,
    foundAtOpen: true,
    settledAutomatically: false,
    origin: (listed.origin as JobEventOrigin | null) ?? null,
    joinedBy: originsOf(listed.joinedBy),
    acknowledgedBy: (listed.acknowledgedBy as JobEventOrigin | null) ?? null,
    lastChangeBy: (listed.lastChangeBy as JobEventOrigin | null) ?? null,
    eventId: textOf(listed.eventId),
    canceling: false,
  }
}

// The scan an event makes: it needs the folder and the start, which the events of a scan's beginning
// carry. Null when the event has too little (the scan is then learnt from the server's list)
export function scanJobOfEvent(
  event: JobEventEnvelope,
  folderOfPath: (path: string) => FolderRef | null,
): ScanJob | null {
  const { payload } = event
  const rootFolderPath = textOf(payload.rootFolderPath)
  const startedAt = textOf(payload.startedAt)
  const folder = rootFolderPath ? folderOfPath(rootFolderPath) : null
  if (!event.jobExternalId || !folder || !startedAt) return null
  return {
    jobExternalId: event.jobExternalId,
    rootFolderId: folder.id,
    rootFolderPath: folder.path,
    status: 'queued',
    startedAt,
    finishedAt: null,
    itemCount: null,
    warningCount: null,
    error: null,
    errorReason: null,
    replacedBy: null,
    blockedBy: null,
    waitedBehind: null,
    foundAtOpen: false,
    settledAutomatically: false,
    origin: event.origin,
    joinedBy: [],
    acknowledgedBy: null,
    lastChangeBy: null,
    eventId: null,
    canceling: false,
  }
}

// A scan the user answered no longer waits for the user: what it waited behind is kept, so the Jobs
// page can still say it
export function noteWaitedBehind(job: ScanJob) {
  if (job.acknowledgedBy && job.blockedBy) job.waitedBehind = job.blockedBy.rootFolderPath
}

export function applyEventToScanJob(job: ScanJob, event: JobEventEnvelope, now: number) {
  const { payload } = event
  const status = STATUS_OF_SERVER[textOf(payload.status) ?? '']
  keepEnd(job, status, payload)
  if (status) job.status = status
  // The server's start time: a scan this tab started began on the browser's clock (the start answer
  // says none), and the lists sort every scan by one clock
  job.startedAt = textOf(payload.startedAt) ?? job.startedAt
  const ended = job.status !== 'queued' && job.status !== 'running'
  if (!job.endedAs) job.finishedAt = ended ? new Date(now).toISOString() : null
  if (job.status !== 'queued' && job.blockedBy) job.waitedBehind = job.blockedBy.rootFolderPath
  job.blockedBy = job.status === 'queued' ? (blockerOf(payload.blockedBy) ?? job.blockedBy) : null
  job.foundAtOpen = false
  if (job.status === 'done') {
    job.itemCount = numberOf(payload.count)
    job.warningCount = numberOf(payload.warningCount)
  }
  if (job.status === 'failed') {
    job.error = textOf(payload.error)
    job.errorReason = textOf(payload.errorReason)
  }
  if (job.status === 'replaced') job.replacedBy = textOf(payload.replacedBy)
  if (typeof payload.settledAutomatically === 'boolean')
    job.settledAutomatically = payload.settledAutomatically
  if (ended) job.canceling = false
  job.origin = event.origin ?? job.origin
  job.joinedBy = originsOf(payload.joinedBy)
  job.acknowledgedBy = (payload.acknowledgedBy as JobEventOrigin | null) ?? null
  noteWaitedBehind(job)
  // A drop is the server's own change: it says nothing of who ended the scan, which the end keeps
  if (!job.endedAs) job.lastChangeBy = event.lastChangeBy
  job.eventId = event.eventId
}

// A scan the tab held as active that a server of a newer boot does not list was lost with its restart: it
// ended failed, as far as this tab can tell. Its boot is its last event's, else the one the tab last
// fetched from. A scan still being started (no answer yet) is not a job here: its request is sent again
// to the new server, which may start it
export function failScansLostInRestart(
  held: Record<string, ScanJob>,
  listedIds: Set<string | null>,
  boots: { bootOfList: number; fetchedBoot: number | null },
  finishedAt: string,
): ScanJob[] {
  return Object.values(held)
    .filter(
      (job) =>
        !listedIds.has(job.jobExternalId) &&
        lostInRestart(job, boots.bootOfList, boots.fetchedBoot),
    )
    .map((job) => failedByRestart(job, finishedAt))
}

function lostInRestart(job: ScanJob, bootOfList: number, fetchedBoot: number | null) {
  if (job.status !== 'queued' && job.status !== 'running') return false
  const boot = parseJobEventId(job.eventId)?.boot ?? fetchedBoot
  return boot !== null && boot < bootOfList
}

const failedByRestart = (job: ScanJob, finishedAt: string): ScanJob => ({
  ...job,
  status: 'failed',
  errorReason: SCAN_SERVER_RESTARTED,
  error: null,
  finishedAt,
  canceling: false,
})

// A scan the page knows only from a command's answer: it runs until the server says otherwise
export function newRunningJob(
  jobExternalId: string,
  folder: FolderRef,
  status: 'queued' | 'running',
  blockedBy: ScanJob['blockedBy'],
  startedAtMs: number,
): ScanJob {
  return {
    jobExternalId,
    rootFolderId: folder.id,
    rootFolderPath: folder.path,
    status,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: null,
    itemCount: null,
    warningCount: null,
    error: null,
    errorReason: null,
    replacedBy: null,
    blockedBy,
    waitedBehind: null,
    foundAtOpen: false,
    settledAutomatically: false,
    origin: null,
    joinedBy: [],
    acknowledgedBy: null,
    lastChangeBy: null,
    eventId: null,
    canceling: false,
  }
}
