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
import {
  STATUS_OF_SERVER,
  applyEventToScanJob,
  isObject,
  textOf,
} from '@/stores/libraryImportScanJobParsing'
import { isOwnChange } from '@/utils/libraryImportScanJobActors'
import type { FolderRef, ScanJob, ScanJobStatus } from '@/stores/libraryImportScanJobs'
import type { JobEventEnvelope, JobEventOrigin } from '@/services/jobEvents/jobEventTypes'

// What the page does with the server's refusals of a start: the ones it can say in words, and the one that
// is no refusal (a resent start whose scan already ended)

// The refusals of a start the page can say in words, kept with the server's code
export const START_REFUSAL_CODES = [
  'root_folder_not_found',
  'root_folder_scan_unavailable',
  'job_id_conflict',
  'job_ended',
]

export interface EndOfStart {
  status: ScanJobStatus
  // The server's word for it, as an event says it
  statusWord: string
  jobExternalId: string
  replacedBy: string | null
  errorReason: string | null
}

const isActive = (status: ScanJobStatus) => status === 'queued' || status === 'running'

// A start the server answers 409 job_ended (it was sent again, and the scan it led to is over): the
// answer's details say how it ended. Null when they say no end the page can show (no readable status, or
// one that is not an end)
export function endOfStartRefused(error: unknown, jobExternalIdMade: string): EndOfStart | null {
  const { body } = error as { body?: { details?: Record<string, unknown> } }
  const details = isObject(body?.details) ? body.details : null
  const statusWord = textOf(details?.status) ?? ''
  const status = STATUS_OF_SERVER[statusWord]
  if (!details || !status || isActive(status)) return null
  return {
    status,
    statusWord,
    jobExternalId:
      textOf(details.scanJobExternalId) ?? textOf(details.jobExternalId) ?? jobExternalIdMade,
    replacedBy: textOf(details.replacedBy),
    errorReason: textOf(details.errorReason),
  }
}

// What the end of a start needs of the scans of the tab
export interface ScansOfStart {
  // The tab's scans, as they are now (a resync replaces them all)
  byId: () => Record<string, ScanJob>
  own: () => JobEventOrigin
  now: () => number
  // A scan the page knows only from an answer: it runs until the server says otherwise
  newRunningJob: (jobExternalId: string, folder: FolderRef) => ScanJob
  rememberSeenEnded: (job: ScanJob) => void
  announce: (job: ScanJob, before: ScanJob | null) => void
}

// The end of the scan a resent start led to, shown as the event that ends the scan would show it: the scan
// is made when the tab did not know it, then ends, so every store sees it end. A scan the tab already saw
// end is shown as it is: its end was told once
export function showEndOfStart(
  scans: ScansOfStart,
  folder: FolderRef,
  jobExternalIdMade: string,
  end: EndOfStart,
) {
  const byId = scans.byId()
  let job = byId[end.jobExternalId]
  if (job && !isActive(job.status)) return { outcome: 'ended', job }
  if (!job) {
    byId[end.jobExternalId] = scans.newRunningJob(end.jobExternalId, folder)
    job = byId[end.jobExternalId]!
  }
  const before = { ...job }
  // The start was this tab's: the scan is its own, or the one it joined (that the answer lost)
  const me = scans.own()
  const joinedItself = end.jobExternalId !== jobExternalIdMade
  if (!joinedItself) job.origin = job.origin ?? me
  const joinedBy =
    joinedItself && !job.joinedBy.some((who) => isOwnChange(who, me))
      ? [...job.joinedBy, me]
      : job.joinedBy
  const ending = {
    jobType: 'UnmatchedScan',
    jobExternalId: end.jobExternalId,
    eventId: job.eventId ?? '',
    triggeredBy: null,
    origin: null,
    lastChangeBy: job.lastChangeBy,
    payload: {
      status: end.statusWord,
      errorReason: end.errorReason,
      replacedBy: end.replacedBy,
      joinedBy,
      acknowledgedBy: job.acknowledgedBy,
    },
  } as JobEventEnvelope
  applyEventToScanJob(job, ending, scans.now(), me)
  // The end is the answer's, not an event's: the scan stays at the last event it has
  job.eventId = before.eventId
  scans.rememberSeenEnded(job)
  scans.announce(job, before)
  return { outcome: 'ended', job }
}
