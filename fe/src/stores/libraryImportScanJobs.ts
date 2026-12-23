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
  failedByRestart,
  scansLostInRestart,
  applyEventToScanJob,
  blockerOf,
  noteWaitedBehind,
  originsOf,
  scanJobOfEvent,
  scanJobOfListed,
  textOf,
} from '@/stores/libraryImportScanJobParsing'
import {
  START_REFUSAL_CODES,
  endOfStartRefused,
  showEndOfStart,
} from '@/stores/libraryImportScanStart'
import {
  SEEN_ENDED_STORAGE_KEY,
  forgetSeenEndedScans,
  readSeenEndedScans,
  rememberSeenEndedScan,
} from '@/stores/libraryImportScanSeenEnded'
import { reactive } from 'vue'
import { logger } from '@/utils/logger'
import { compareJobEventIds, parseJobEventId } from '@/services/jobEvents/jobEventId'
import type {
  JobEventEnvelope,
  JobEventOrigin,
  ResyncAnswer,
} from '@/services/jobEvents/jobEventTypes'

// The Library Import scans of this tab, as the server's events and answers tell them. Nothing here is
// shared with another tab or kept as the scans' truth in the browser: every tab reads the same server.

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
  // How a replaced or expired scan ended, which its status no longer says
  endedAs?: 'done' | 'failed' | 'canceled'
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
  // Loads the folders again (another browser may have added one); rejects when it cannot
  reloadFolders: () => Promise<void>
  // The tab's state is in doubt: the service fetches it all again
  requestResync: (reason: string) => void
  command: (command: string, payload: unknown) => Promise<unknown>
  query: (query: string, payload: unknown) => Promise<unknown>
  now: () => number
  newJobId: () => string
  storage: Storage
}

export { SEEN_ENDED_STORAGE_KEY }

// What the server says of a refusal (its body's message): the api error itself names only the status
function wordsOfServer(error: Error & { body?: unknown }): string {
  const message = (error.body as { message?: unknown } | null | undefined)?.message
  return typeof message === 'string' && message.trim() ? message : error.message
}

export class ScanStartRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export function createScanJobs(deps: ScanJobsDeps) {
  const state = reactive({ byId: {} as Record<string, ScanJob> })
  const listeners = new Set<(change: ScanJobChange) => void>()

  const readSeenEnded = () => readSeenEndedScans(deps.storage)
  const rememberSeenEnded = (job: ScanJob) => rememberSeenEndedScan(deps.storage, job)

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

  const jobOfListed = (listed: Record<string, unknown>) =>
    scanJobOfListed(listed, deps.folderOfPath, deps.now())
  const jobOfEvent = (event: JobEventEnvelope) => scanJobOfEvent(event, deps.folderOfPath)

  const applyTo = (job: ScanJob, event: JobEventEnvelope) =>
    applyEventToScanJob(job, event, deps.now())

  function applyEvent(event: JobEventEnvelope) {
    if (!event.jobExternalId) return
    const known = state.byId[event.jobExternalId]
    if (isStale(known, event.eventId)) return
    const before = known ? { ...known } : null
    const job = known ?? jobOfEvent(event)
    if (!job) {
      // The folder may be one another browser added, or too little to make the scan from: the tab learns it
      if (!known) learnAbout(event)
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

  // The events of a scan the tab is learning, by scan: those that come while it asks are applied after,
  // in order, and ask nothing again
  const learning = new Map<string, JobEventEnvelope[]>()
  let fetchedBoot: number | null = null // of the last fetch: the boot of a scan with no event
  // Moves at every reset: a scan being learnt across one is not made
  let signedInSince = 0
  // The scans learnt not to be the tab's (their folder was removed, the server's list does not hold them):
  // their later events are dropped, until the next resync, which may find the folder back
  const notTheTabs = new Set<string>()

  function learnAbout(event: JobEventEnvelope) {
    const id = event.jobExternalId!
    if (notTheTabs.has(id)) return
    const waiting = learning.get(id)
    if (waiting) {
      waiting.push(event)
      return
    }
    learning.set(id, [event])
    const since = signedInSince
    learn(id).catch((error) => {
      // A sign-out overtook it: what it could not learn is not the next user's to fetch again
      if (since !== signedInSince) return
      // What the tab could not learn is in doubt: the service fetches everything again, with its retries
      learning.delete(id)
      deps.requestResync(`could not learn the scan ${id}: ${(error as Error).message}`)
    })
  }

  // Applies, once the scan is made, the events that were waiting for it, in the order the service gave them
  function applyLearnt(id: string) {
    const events = learning.get(id) ?? []
    learning.delete(id)
    for (const waiting of events) applyEvent(waiting)
  }

  // A folder the tab lacks is loaded again once (another browser may have added it); a folder still
  // unknown was removed, and its scans are not the tab's. Then the scan is made from the event when it
  // holds enough, else from the server's list: the scans the tab does not have are added, a scan an
  // event spoke of is news, not something found when the page opened, and the events are applied after,
  // those newer than the list
  async function learn(id: string) {
    const first = learning.get(id)![0]!
    const learningSince = signedInSince
    if (isUnknownFolder(first)) {
      await deps.reloadFolders()
      if (learningSince !== signedInSince) return
      if (isUnknownFolder(first)) {
        learning.delete(id)
        notTheTabs.add(id)
        return
      }
    }
    if (jobOfEvent(first)) {
      applyLearnt(id)
      return
    }
    const answer = (await deps.query('list', {})) as { jobs?: Array<Record<string, unknown>> }
    // The user signed out while it was asked: the answer is not the next user's
    if (learningSince !== signedInSince) return
    for (const listed of answer.jobs ?? []) {
      const job = jobOfListed(listed)
      if (!job || state.byId[job.jobExternalId]) continue
      if (job.jobExternalId === id) job.foundAtOpen = false
      state.byId[job.jobExternalId] = job
      announce(state.byId[job.jobExternalId]!, null, null)
    }
    // Applied only when the list had the scan: it would ask the list again for ever otherwise
    if (state.byId[id]) applyLearnt(id)
    else {
      learning.delete(id)
      notTheTabs.add(id)
    }
  }

  // The whole state again, as a new browser asks for it: the server's list, plus the scans this tab saw
  // end that the server no longer holds. What only this tab knows (its cancel on its way) is kept
  async function resync(isCurrent: () => boolean): Promise<ResyncAnswer> {
    const answer = (await deps.query('list', {})) as {
      jobs?: Array<Record<string, unknown>>
      latestEventId: string | null
      bootTimestamp: number
      eventReplayLimit: number
    }
    const reported = () => ({
      latestEventId: answer.latestEventId,
      bootTimestamp: answer.bootTimestamp,
      eventReplayLimit: answer.eventReplayLimit,
    })
    // A scan of a folder this tab lacks (another browser added it): the folders are loaded again, once; a
    // failure fails the resync, tried again. A folder still unknown after that was removed: not the tab's
    const hasUnknownFolder = (answer.jobs ?? []).some((listed) => {
      const rootFolderPath = textOf(listed.rootFolderPath)
      return !!rootFolderPath && !deps.folderOfPath(rootFolderPath)
    })
    if (hasUnknownFolder) await deps.reloadFolders()
    // The user signed out while it was asked: the answer is not the next user's, nothing of it is written
    if (!isCurrent()) return reported()
    const fresh: Record<string, ScanJob> = {}
    for (const seen of readSeenEnded()) fresh[seen.jobExternalId] = seen
    for (const listedJob of answer.jobs ?? []) {
      const job = jobOfListed(listedJob)
      if (!job) continue
      job.canceling = state.byId[job.jobExternalId]?.canceling ?? false
      fresh[job.jobExternalId] = job
    }
    // A scan this tab saw finish that the server no longer lists lost its results
    const listedIds = new Set((answer.jobs ?? []).map((listed) => textOf(listed.jobExternalId)))
    for (const job of Object.values(fresh))
      if (job.status === 'done' && !listedIds.has(job.jobExternalId)) job.status = 'expired'
    for (const lost of scansLostInRestart(state.byId, listedIds, answer.bootTimestamp, fetchedBoot))
      fresh[lost.jobExternalId] = failedByRestart(lost, new Date(deps.now()).toISOString())
    fetchedBoot = answer.bootTimestamp
    // What this tab knew and the server now says otherwise is news to the page (the results of its own
    // scan are read then), unlike the scans it finds for the first time
    const before = state.byId
    const changed = Object.values(fresh).filter((job) => {
      const known = before[job.jobExternalId]
      return known !== undefined && known.status !== job.status
    })
    for (const job of changed) job.foundAtOpen = false
    state.byId = fresh
    notTheTabs.clear()
    for (const job of changed) announce(job, { ...before[job.jobExternalId]! }, null)
    return reported()
  }

  // The user signed out: the scans, those being learnt and the scans seen ending go
  function reset() {
    state.byId = {}
    learning.clear()
    notTheTabs.clear()
    signedInSince++
    forgetSeenEndedScans(deps.storage)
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
    announce(job, before, null)
  }

  // A scan the page knows only from a command's answer: it runs until the server says otherwise
  function newRunningJob(
    jobExternalId: string,
    folder: FolderRef,
    status: 'queued' | 'running',
    blockedBy: ScanJob['blockedBy'],
  ): ScanJob {
    return {
      jobExternalId,
      rootFolderId: folder.id,
      rootFolderPath: folder.path,
      status,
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
      canceling: false,
    }
  }

  const scansOfStart = {
    byId: () => state.byId,
    own: deps.own,
    now: deps.now,
    newRunningJob: (id: string, folder: FolderRef) => newRunningJob(id, folder, 'running', null),
    rememberSeenEnded,
    announce: (job: ScanJob, before: ScanJob | null) => announce(job, before, null),
  }

  // The page may make the scan's id itself, to show the scan while its start is on its way
  async function start(rootFolderId: number, jobExternalIdMade: string = deps.newJobId()) {
    const since = signedInSince
    const folder = deps.folderOfId(rootFolderId)
    if (!folder) throw new ScanStartRefused('root_folder_not_found', 'Root folder not found')
    let answer: Record<string, unknown>
    try {
      answer = (await deps.command('start', {
        rootFolderId,
        jobExternalId: jobExternalIdMade,
      })) as Record<string, unknown>
    } catch (error) {
      // A sign-out overtook the start: its end is not shown to the next user
      if (since !== signedInSince) throw error
      const { code } = error as { code?: string }
      if (code === 'job_ended') {
        const end = endOfStartRefused(error, jobExternalIdMade)
        if (end) return showEndOfStart(scansOfStart, folder, jobExternalIdMade, end)
      }
      if (code && START_REFUSAL_CODES.includes(code))
        throw new ScanStartRefused(code, wordsOfServer(error as Error & { body?: unknown }))
      throw error
    }
    // The scan its start made, or the one of its folder that it joined: the answer names it
    const jobExternalId = textOf(answer.jobExternalId)
    if (!jobExternalId)
      throw new Error('The server answered the start of a scan, and names no scan')
    const outcome = textOf(answer.outcome) ?? 'started'
    const blockedBy = blockerOf(answer.blockedBy)
    // Overtaken by a sign-out: the scan is told to the caller, and written nowhere
    if (since !== signedInSince)
      return { outcome, job: newRunningJob(jobExternalId, folder, 'running', blockedBy) }
    let job = state.byId[jobExternalId]
    if (!job) {
      state.byId[jobExternalId] = newRunningJob(
        jobExternalId,
        folder,
        outcome === 'queued' || blockedBy ? 'queued' : 'running',
        blockedBy,
      )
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
    const since = signedInSince
    job.canceling = true
    try {
      const answer = (await deps.command('cancel', { jobExternalId })) as Record<string, unknown>
      // A resync may have replaced the scan while the cancel was on its way; a sign-out, all of them
      const current = state.byId[jobExternalId]
      if (current && since === signedInSince) applyAnswer(current, answer)
    } catch (error) {
      const current = state.byId[jobExternalId]
      if (current && since === signedInSince) current.canceling = false
      throw error
    }
  }

  async function acknowledge(jobExternalId: string) {
    const since = signedInSince
    const answer = (await deps.command('acknowledge', { jobExternalId })) as Record<string, unknown>
    // The scan as the tab has it now: a resync may have replaced it while the command was on its way
    const job = state.byId[jobExternalId]
    if (job && since === signedInSince) applyAnswer(job, answer)
  }

  async function fail(jobExternalId: string, reason: string) {
    const since = signedInSince
    let answer: Record<string, unknown>
    try {
      answer = (await deps.command('fail', { jobExternalId, reason })) as Record<string, unknown>
    } catch (error) {
      // Another browser's scan is not this tab's to fail: a refusal, nothing changes
      if ((error as { code?: string }).code !== 'not_a_participant') throw error
      logger.debug(`[libraryImport] The server refused to fail ${jobExternalId}: not a participant`)
      return
    }
    const job = state.byId[jobExternalId]
    if (!job || since !== signedInSince) return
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
    reset,
    start,
    cancel,
    acknowledge,
    fail,
  }
}
