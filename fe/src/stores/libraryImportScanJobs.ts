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
import { reactive } from 'vue'
import { compareJobEventIds, parseJobEventId } from '@/services/jobEvents/jobEventId'
import { SCAN_HISTORY_SHOWN } from '@/utils/libraryImportScanTask'
import { isOwnChange } from '@/utils/libraryImportScanJobActors'
import type {
  JobEventEnvelope,
  JobEventOrigin,
  ResyncAnswer,
} from '@/services/jobEvents/jobEventTypes'

// The Library Import scans of this tab, as the server's events and answers tell them. Nothing here is
// shared with another tab or kept as the scans' truth in the browser: every tab reads the same server

export type ScanJobStatus =
  | 'queued'
  | 'running'
  | 'done'
  | 'failed'
  | 'canceled'
  | 'replaced'
  | 'expired'

export interface ScanJob {
  jobExternalId: string
  rootFolderId: number
  rootFolderPath: string
  status: ScanJobStatus
  startedAt: string
  finishedAt: string | null
  itemCount: number | null
  warningCount: number | null
  error: string | null
  errorReason: string | null
  replacedBy: string | null
  // The job ahead of it, while it is queued behind another
  blockedBy: { rootFolderPath: string; startedAt: string } | null
  // The folder of the job it waited behind, once it no longer waits
  waitedBehind: string | null
  // The list showed it when the tab opened and no event changed it since: not news
  foundAtOpen: boolean
  // Started by itself once the job ahead ended, with nobody having answered "Queue my scan"
  settledAutomatically: boolean
  origin: JobEventOrigin | null
  joinedBy: JobEventOrigin[]
  acknowledgedBy: JobEventOrigin | null
  lastChangeBy: JobEventOrigin | null
  // The last event applied to it: an older one never changes it
  eventId: string | null
  // The last change was this tab's own: it shows it already, so no reveal
  lastChangeOwn: boolean
  // This tab's cancel is on its way: shown at once, the server's event says how it ended
  canceling: boolean
}

export interface FolderRef {
  id: number
  name: string
  path: string
}

// What a change of a scan tells the tab's other stores (reveal, toasts, results): the scan now, and what
// it was before (null for a scan the tab just learnt of)
export interface ScanJobChange {
  job: ScanJob
  before: ScanJob | null
  event: JobEventEnvelope | null
}

export interface ScanJobsDeps {
  own: () => JobEventOrigin
  folderOfPath: (path: string) => FolderRef | null
  folderOfId: (id: number) => FolderRef | null
  command: (command: string, payload: unknown) => Promise<unknown>
  query: (query: string, payload: unknown) => Promise<unknown>
  now: () => number
  newJobId: () => string
  storage: Storage
}

export class ScanStartRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

// The server's status words, as the page names them
const STATUS_OF_SERVER: Record<string, ScanJobStatus> = {
  Queued: 'queued',
  Processing: 'running',
  Completed: 'done',
  Failed: 'failed',
  Canceled: 'canceled',
  Replaced: 'replaced',
  Expired: 'expired',
}

// The scans this tab saw end, kept in the tab's session storage: after a reload they are still in its
// history, though the server may no longer hold them
export const SEEN_ENDED_STORAGE_KEY = 'listenarr.libraryImport.seenEndedScans'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const textOf = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const numberOf = (value: unknown): number | null => (typeof value === 'number' ? value : null)

function originsOf(value: unknown): JobEventOrigin[] {
  return Array.isArray(value) ? (value as JobEventOrigin[]) : []
}

function blockerOf(value: unknown): ScanJob['blockedBy'] {
  if (!isObject(value)) return null
  const rootFolderPath = textOf(value.rootFolderPath)
  const startedAt = textOf(value.startedAt)
  return rootFolderPath && startedAt ? { rootFolderPath, startedAt } : null
}

export function createScanJobs(deps: ScanJobsDeps) {
  const state = reactive({ byId: {} as Record<string, ScanJob> })
  const listeners = new Set<(change: ScanJobChange) => void>()

  function readSeenEnded(): ScanJob[] {
    try {
      const saved = JSON.parse(deps.storage.getItem(SEEN_ENDED_STORAGE_KEY) ?? '[]')
      return Array.isArray(saved) ? (saved as ScanJob[]) : []
    } catch {
      return []
    }
  }

  // Newest started first, the ten the history shows
  function rememberSeenEnded(job: ScanJob) {
    const kept = [
      job,
      ...readSeenEnded().filter((seen) => seen.jobExternalId !== job.jobExternalId),
    ]
      .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))
      .slice(0, SCAN_HISTORY_SHOWN)
    try {
      deps.storage.setItem(SEEN_ENDED_STORAGE_KEY, JSON.stringify(kept))
    } catch {
      /* non-fatal: the history just does not survive a reload */
    }
  }

  for (const seen of readSeenEnded()) state.byId[seen.jobExternalId] = seen

  function announce(job: ScanJob, before: ScanJob | null, event: JobEventEnvelope | null) {
    listeners.forEach((listener) => listener({ job, before, event }))
  }

  // Whether the job already has an event as new as this one (or newer): it is dropped
  function isStale(job: ScanJob | undefined, eventId: string): boolean {
    const jobId = parseJobEventId(job?.eventId)
    const incoming = parseJobEventId(eventId)
    return !!jobId && !!incoming && compareJobEventIds(incoming, jobId) <= 0
  }

  // A scan as the server's list describes it (also what a resync replaces the state with)
  function jobOfListed(listed: Record<string, unknown>): ScanJob | null {
    const rootFolderPath = textOf(listed.rootFolderPath)
    const folder = rootFolderPath ? deps.folderOfPath(rootFolderPath) : null
    const status = STATUS_OF_SERVER[textOf(listed.status) ?? '']
    const jobExternalId = textOf(listed.jobExternalId)
    if (!folder || !status || !jobExternalId) return null
    return {
      jobExternalId,
      rootFolderId: folder.id,
      rootFolderPath: folder.path,
      status,
      startedAt: textOf(listed.enqueuedAt) ?? new Date(deps.now()).toISOString(),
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
      lastChangeOwn: false,
      canceling: false,
    }
  }

  // The scan an event makes: it needs the folder and the start, which the events of a scan's beginning
  // carry. Null when the event has too little (the scan is then learnt from the server's list)
  function jobOfEvent(event: JobEventEnvelope): ScanJob | null {
    const { payload } = event
    const rootFolderPath = textOf(payload.rootFolderPath)
    const startedAt = textOf(payload.startedAt)
    const folder = rootFolderPath ? deps.folderOfPath(rootFolderPath) : null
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
      lastChangeOwn: false,
      canceling: false,
    }
  }

  // A scan the user answered no longer waits for the user: what it waited behind is kept, so the Jobs
  // page can still say it
  function noteWaitedBehind(job: ScanJob) {
    if (job.acknowledgedBy && job.blockedBy) job.waitedBehind = job.blockedBy.rootFolderPath
  }

  function applyTo(job: ScanJob, event: JobEventEnvelope) {
    const { payload } = event
    const status = STATUS_OF_SERVER[textOf(payload.status) ?? '']
    if (status) job.status = status
    const ended = job.status !== 'queued' && job.status !== 'running'
    job.finishedAt = ended ? new Date(deps.now()).toISOString() : null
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
    job.lastChangeBy = event.lastChangeBy
    job.eventId = event.eventId
    job.lastChangeOwn = isOwnChange(event.triggeredBy, deps.own())
  }

  function applyEvent(event: JobEventEnvelope) {
    if (!event.jobExternalId) return
    const known = state.byId[event.jobExternalId]
    if (isStale(known, event.eventId)) return
    const before = known ? { ...known } : null
    const job = known ?? jobOfEvent(event)
    if (!job) {
      // Too little to make the scan from: the list has all of it
      if (!known && !isUnknownFolder(event)) void learn(event)
      return
    }
    applyTo(job, event)
    state.byId[job.jobExternalId] = job
    if (job.status !== 'queued' && job.status !== 'running') rememberSeenEnded(job)
    announce(state.byId[job.jobExternalId]!, before, event)
  }

  // An event of a folder this page does not have (removed since) makes no scan
  function isUnknownFolder(event: JobEventEnvelope): boolean {
    const rootFolderPath = textOf(event.payload.rootFolderPath)
    return !!rootFolderPath && !deps.folderOfPath(rootFolderPath)
  }

  // Asks the server for its scans and adds those this tab does not have. A scan an event spoke of is
  // news, not something found when the page opened; the event is applied after, if it is newer than
  // the list
  async function learn(event: JobEventEnvelope) {
    const answer = (await deps.query('list', {})) as { jobs?: Array<Record<string, unknown>> }
    for (const listed of answer.jobs ?? []) {
      const job = jobOfListed(listed)
      if (!job || state.byId[job.jobExternalId]) continue
      if (job.jobExternalId === event.jobExternalId) job.foundAtOpen = false
      state.byId[job.jobExternalId] = job
      announce(state.byId[job.jobExternalId]!, null, null)
    }
    // Applied only when the list had the scan: it would ask the list again for ever otherwise
    if (state.byId[event.jobExternalId!]) applyEvent(event)
  }

  // The whole state again, as a new browser asks for it: the server's list, plus the scans this tab saw
  // end that the server no longer holds. What only this tab knows (its cancel on its way) is kept
  async function resync(): Promise<ResyncAnswer> {
    const answer = (await deps.query('list', {})) as {
      jobs?: Array<Record<string, unknown>>
      latestEventId: string | null
      bootTimestamp: number
      eventReplayLimit: number
    }
    const fresh: Record<string, ScanJob> = {}
    for (const seen of readSeenEnded()) fresh[seen.jobExternalId] = seen
    for (const listedJob of answer.jobs ?? []) {
      const job = jobOfListed(listedJob)
      if (!job) continue
      job.canceling = state.byId[job.jobExternalId]?.canceling ?? false
      fresh[job.jobExternalId] = job
    }
    // A scan this tab saw finish that the server no longer lists lost its results with it
    const listedIds = new Set((answer.jobs ?? []).map((listed) => textOf(listed.jobExternalId)))
    for (const job of Object.values(fresh))
      if (job.status === 'done' && !listedIds.has(job.jobExternalId)) job.status = 'expired'
    // What this tab knew and the server now says otherwise happened while its events were missed: it is news
    // to the page (the results of its own scan are read then), unlike the scans it finds for the first time
    const before = state.byId
    const changed = Object.values(fresh).filter((job) => {
      const known = before[job.jobExternalId]
      return known !== undefined && known.status !== job.status
    })
    for (const job of changed) job.foundAtOpen = false
    state.byId = fresh
    for (const job of changed) announce(job, { ...before[job.jobExternalId]! }, null)
    return {
      latestEventId: answer.latestEventId,
      bootTimestamp: answer.bootTimestamp,
      eventReplayLimit: answer.eventReplayLimit,
    }
  }

  // What a command's answer says of the scan: the actors and the state at the event it names. An event
  // that came first and is newer stands
  function applyAnswer(job: ScanJob, answer: Record<string, unknown>) {
    const eventId = textOf(answer.eventId)
    if (eventId && isStale(job, eventId)) return
    const before = { ...job }
    const status = STATUS_OF_SERVER[textOf(answer.status) ?? '']
    if (status) {
      job.status = status
      if (status !== 'queued' && status !== 'running') {
        job.finishedAt = new Date(deps.now()).toISOString()
        job.canceling = false
      }
    }
    job.origin = (answer.origin as JobEventOrigin | null) ?? job.origin
    job.joinedBy = originsOf(answer.joinedBy)
    job.acknowledgedBy = (answer.acknowledgedBy as JobEventOrigin | null) ?? null
    noteWaitedBehind(job)
    job.lastChangeBy = (answer.lastChangeBy as JobEventOrigin | null) ?? null
    job.eventId = eventId ?? job.eventId
    job.lastChangeOwn = true
    announce(job, before, null)
  }

  // The refusals of a start the page can say in words, kept with the server's code
  const START_REFUSAL_CODES = [
    'root_folder_not_found',
    'root_folder_scan_unavailable',
    'job_id_conflict',
    'job_ended',
  ]

  // The page may make the scan's id itself, to show the scan while its start is on its way
  async function start(rootFolderId: number, jobExternalIdMade: string = deps.newJobId()) {
    const folder = deps.folderOfId(rootFolderId)
    if (!folder) throw new ScanStartRefused('root_folder_not_found', 'Root folder not found')
    let answer: Record<string, unknown>
    try {
      answer = (await deps.command('start', {
        rootFolderId,
        jobExternalId: jobExternalIdMade,
      })) as Record<string, unknown>
    } catch (error) {
      const { code } = error as { code?: string }
      if (code && START_REFUSAL_CODES.includes(code))
        throw new ScanStartRefused(code, (error as Error).message)
      throw error
    }
    // The scan its start made, or the one of its folder that it joined: the answer names it
    const jobExternalId = textOf(answer.jobExternalId)!
    const outcome = textOf(answer.outcome) ?? 'started'
    const blockedBy = blockerOf(answer.blockedBy)
    let job = state.byId[jobExternalId]
    if (!job) {
      job = {
        jobExternalId,
        rootFolderId: folder.id,
        rootFolderPath: folder.path,
        status: outcome === 'queued' || blockedBy ? 'queued' : 'running',
        startedAt: new Date(deps.now()).toISOString(),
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
        lastChangeOwn: true,
        canceling: false,
      }
      state.byId[jobExternalId] = job
      job = state.byId[jobExternalId]!
    }
    // The answer says who started the scan, who joined it and where the events stand (an event that
    // came first and is newer stands); the state is the outcome's
    applyAnswer(job, { ...answer, status: undefined })
    return { outcome, job }
  }

  async function cancel(jobExternalId: string) {
    const job = state.byId[jobExternalId]
    if (!job) return
    job.canceling = true
    try {
      applyAnswer(job, (await deps.command('cancel', { jobExternalId })) as Record<string, unknown>)
    } catch (error) {
      job.canceling = false
      throw error
    }
  }

  async function acknowledge(jobExternalId: string) {
    const job = state.byId[jobExternalId]
    const answer = (await deps.command('acknowledge', { jobExternalId })) as Record<string, unknown>
    if (job) applyAnswer(job, answer)
  }

  async function fail(jobExternalId: string, reason: string) {
    const job = state.byId[jobExternalId]
    const answer = (await deps.command('fail', { jobExternalId, reason })) as Record<
      string,
      unknown
    >
    if (!job) return
    applyAnswer(job, answer)
    if (job.status === 'failed') job.errorReason = reason
  }
  return {
    get jobs(): ScanJob[] {
      // Newest started first; two that started at the same moment, the one learnt last first
      return Object.values(state.byId)
        .reverse()
        .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))
    },
    jobOf: (id: string): ScanJob | undefined => state.byId[id],
    applyEvent,
    onChange: (listener: (change: ScanJobChange) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    resync,
    start,
    cancel,
    acknowledge,
    fail,
  }
}
