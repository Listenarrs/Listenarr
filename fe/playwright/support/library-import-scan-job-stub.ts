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
import type {
  ApiReply,
  LibraryImportUnmatchedFile,
  OwnReplySource,
  RecordedRequest,
} from './api-stubs.js'

// One Library Import scan job as the server answers about it (RootFoldersController.UnmatchedJobs):
// its start (outcome, blockedBy, the 409 of an id that ended), status, results, cancel and fail. The
// state is the one the server holds; the test moves it with the controls below, and the page is
// never told: it asks.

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

/** What the server says about the job. `items` and `expiresAt` only while it holds the job. */
type JobState = {
  status: ServerStatus
  items?: LibraryImportUnmatchedFile[]
  expiresAt?: string
  error?: string
  errorReason?: string
  replacedBy?: string
  warnings?: string[]
  completedAt?: string
}

/** A Library Import scan stubbed by `stubLibraryImportScanJob`, running until the test ends it. */
export type LibraryImportScanJob = {
  /** Completed with these items; `expiresAt`: when the server says it removes the job (default in an hour). */
  finish: (
    items: LibraryImportUnmatchedFile[],
    options?: { expiresAt?: string; warnings?: string[] },
  ) => void
  /** Failed with the reason the status and the results both carry (default `scan-failed`, as the server). */
  fail: (error: string, errorReason?: string) => void
  /** The server restarted: it no longer knows the job (every question about it answers 404). */
  forget: () => void
  /** Canceled by someone else (another tab sharing the scan). */
  cancel: () => void
  /**
   * Completed on the server, the page not knowing yet: its answers still say it runs, until a cancel
   * reaches it, which then finds it completed (the cancel came too late).
   */
  finishUnseen: (items: LibraryImportUnmatchedFile[]) => void
  /** A queued job's turn came: it runs. */
  run: () => void
  /** A newer scan of the folder completed: the server no longer holds this job, and says which replaced it. */
  replace: (replacedBy: string) => void
  /** The hour the server keeps an ended job passed: it no longer holds it. */
  expire: () => void
  /** The server does not answer (the network, a proxy's 503): every answer about the job fails, not 404. */
  setUnreachable: (unreachable: boolean) => void
}

export type LibraryImportScanJobOptions = {
  /**
   * The scan was started by another browser: while it is queued or running, every start of its folder
   * joins it, answered with its id.
   */
  startedElsewhere?: boolean
  /**
   * The job is the page's own, but another job (of any folder) is active ahead of it: the start answers
   * `queued`, and the status `Queued` with this blocker, until `run`.
   */
  queuedBehind?: ScanBlocker
  /**
   * The id the page sends for its start already ended on the server (a cancel or failure it kept, a
   * replaced or expired job): the start is refused with the 409 `unmatched_scan_job_ended`.
   */
  endedBeforeStart?: { status: ServerStatus; replacedBy?: string; errorReason?: string }
  /** The start's answer is held back until this settles: the page may leave Library Import meanwhile. */
  holdStartUntil?: Promise<unknown>
  /** The cancel's answer is held back until this settles: the page's cancel is on its way meanwhile. */
  holdCancelUntil?: Promise<unknown>
}

/**
 * What the stubbed server holds of each folder, shared by the folder's jobs: a job that starts, here or
 * in another browser, replaces the folder's ended jobs and drops the folder's saved results, as the
 * server does at the start (a join replaces nothing).
 */
export class ScanFolders {
  private readonly jobs = new Map<number, Set<EndedJobReplacer>>()
  /** The folders whose saved results the server dropped: they answer empty. */
  readonly savedResultsDropped = new Set<number>()
  /** The path of each folder, as the server's list of jobs names it (set by `stubRootFolders`). */
  readonly paths = new Map<number, string>()
  /** What each job holds says of itself for the server's list of jobs, in the order they were stubbed. */
  private readonly listings: Array<() => ListedJob | null> = []

  addListing(listing: () => ListedJob | null) {
    this.listings.push(listing)
  }

  /** GET unmatched-jobs: the jobs the server holds, whichever browser started them, newest first. */
  listed(): ListedJob[] {
    return this.listings
      .map((listing) => listing())
      .filter((job): job is ListedJob => job !== null)
      .reverse()
  }

  add(rootFolderId: number, job: EndedJobReplacer) {
    this.jobs.set(rootFolderId, (this.jobs.get(rootFolderId) ?? new Set()).add(job))
  }

  /** A job of the folder completed: the folder's saved results are its results again. */
  completed(rootFolderId: number) {
    this.savedResultsDropped.delete(rootFolderId)
  }

  /** A job of the folder was started (or queued) under this id: its earlier jobs are replaced. */
  started(rootFolderId: number, jobExternalId: string, startedJob: EndedJobReplacer) {
    for (const job of this.jobs.get(rootFolderId) ?? []) if (job !== startedJob) job(jobExternalId)
    this.savedResultsDropped.add(rootFolderId)
  }
}

/** One job in the server's list (UnmatchedJobsController: keys without a value are left out). */
type ListedJob = {
  jobExternalId: string
  rootFolderPath: string
  status: ServerStatus
  enqueuedAt: string
  completedAt?: string
  expiresAt?: string
  itemCount?: number
  errorReason?: string
  blockedBy?: ScanBlocker
}

/** Replaces the job, when it ended, by the job whose id is given. */
type EndedJobReplacer = (replacedBy: string) => void

/** How the stub's routes are registered (ApiStubs's own, which records the calls). */
export type RegisterScanRoute = (
  method: 'GET' | 'POST',
  url: string,
  alias: string,
  reply: OwnReplySource,
) => Promise<void>

const NOT_FOUND: ApiReply = { statusCode: 404, body: { message: 'Scan job not found' } }
const UNREACHABLE: ApiReply = { statusCode: 503, body: { message: 'Service unavailable' } }
// The fail route's 400 for a reason the page may not send (UnmatchedScanFailureReason.IsReportedByPage)
const FAIL_REASON_INVALID: ApiReply = {
  statusCode: 400,
  body: { message: 'A fail needs a known reason.', code: 'unmatched_scan_fail_reason_invalid' },
}
const REASONS_REPORTED_BY_PAGE = new Set(['start-unanswered'])
// What the server says of a failure that named no reason
const DEFAULT_FAILURE_REASON = 'scan-failed'
// The hour a finished job is kept, as the server says it
const RESULTS_KEPT_MS = 3_600_000
// Where the job elsewhere is, for the page to name in its waiting modal
const ELSEWHERE_BLOCKER: ScanBlocker = {
  rootFolderPath: '/another-browser',
  startedAt: '2026-01-01T00:00:00Z',
}

const lastPathSegment = (request: RecordedRequest) =>
  new URL(request.url).pathname.split('/').at(-1) ?? ''
const jobExternalIdSent = (request: RecordedRequest) =>
  (request.body as { jobExternalId: string }).jobExternalId
const isActive = (status: ServerStatus) => status === 'Queued' || status === 'Processing'

export async function registerLibraryImportScanJob(
  register: RegisterScanRoute,
  takenJobExternalIds: Set<string>,
  folders: ScanFolders,
  rootFolderId: number,
  name: string,
  {
    startedElsewhere = false,
    queuedBehind,
    endedBeforeStart,
    holdStartUntil,
    holdCancelUntil,
  }: LibraryImportScanJobOptions = {},
): Promise<LibraryImportScanJob> {
  let jobExternalId: string | null = startedElsewhere ? `started-elsewhere-${name}` : null
  let state: JobState = { status: queuedBehind ? 'Queued' : 'Processing' }
  // Completed, its answers still saying it runs until a cancel finds it so (finishUnseen)
  let unseenEnd: JobState | null = null
  let forgotten = false
  let unreachable = false
  // When the server queued the job, as its results say
  const enqueuedAt = new Date().toISOString()
  // The server started the job. A start that never reached it (the server not answering) leaves the id
  // unknown: its questions answer 404, and a cancel or a fail only records it
  let held = startedElsewhere
  // The server only holds a record of the job (a cancel or a fail of an id it did not know): it
  // answers what became of it, with no results, and refuses a start of its id
  let recorded = false
  const isOwn = (request: RecordedRequest) =>
    jobExternalId !== null && lastPathSegment(request) === jobExternalId
  // The job a start of its folder joins, or its own queue position
  const blocker = () => (startedElsewhere ? ELSEWHERE_BLOCKER : queuedBehind)
  // A job of the folder started after this one ended: the server replaced it at that start
  const replaceIfEnded: EndedJobReplacer = (replacedBy) => {
    if (!held || !['Completed', 'Failed', 'Canceled'].includes(state.status)) return
    state = { status: 'Replaced', replacedBy }
  }
  // A job started elsewhere is replaced by none of this page's starts (a start of its folder joins it)
  if (!startedElsewhere) folders.add(rootFolderId, replaceIfEnded)
  // Its start, whichever browser made it, replaced the folder's ended jobs and dropped its saved
  // results: the server did it when the job was created, so it is done when the stub is made
  if (startedElsewhere) folders.started(rootFolderId, jobExternalId!, replaceIfEnded)

  // The jobs the server holds answer with their state; those it only remembers (replaced, expired,
  // recorded) with what became of them and no results
  const remembered = () => recorded || state.status === 'Replaced' || state.status === 'Expired'
  const unknown = () => forgotten || (!held && !recorded)
  // What the server keeps of an id it did not know: its end, whoever asked
  const record = (ended: JobState) => {
    state = ended
    recorded = true
    held = false
    forgotten = false
  }

  // The list holds the jobs the server holds: not one it forgot, only remembers (replaced, expired,
  // recorded), or never started
  folders.addListing(() => {
    if (jobExternalId === null || !held || unknown() || remembered()) return null
    const { status, completedAt, expiresAt, items, errorReason } = state
    return {
      jobExternalId,
      rootFolderPath: folders.paths.get(rootFolderId) ?? '',
      status,
      enqueuedAt,
      ...(completedAt ? { completedAt } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(status === 'Completed' ? { itemCount: items?.length ?? 0 } : {}),
      ...(status === 'Failed' ? { errorReason: errorReason ?? DEFAULT_FAILURE_REASON } : {}),
      ...(status === 'Queued' && blocker() ? { blockedBy: blocker() } : {}),
    }
  })

  await register(
    'POST',
    `**/api/v1/rootfolders/${rootFolderId}/scan-unmatched`,
    `startLibraryImportScan-${name}`,
    (request) => {
      if (startedElsewhere) {
        if (!isActive(state.status) || forgotten) return null
        return { body: { jobExternalId, outcome: 'joined', blockedBy: ELSEWHERE_BLOCKER } }
      }
      const sent = jobExternalIdSent(request)
      if (jobExternalId === null && !takenJobExternalIds.has(sent)) {
        jobExternalId = sent
        takenJobExternalIds.add(sent)
      }
      if (sent !== jobExternalId) return null
      if (unreachable) return UNREACHABLE
      const ended =
        endedBeforeStart ??
        (recorded ? { status: state.status, errorReason: state.errorReason } : undefined)
      if (ended)
        return {
          statusCode: 409,
          body: {
            message: 'This scan already ended',
            code: 'unmatched_scan_job_ended',
            jobExternalId,
            ...ended,
          },
        }
      // Its start creates the job (a resend of the same id finds it held): the folder's ended jobs go
      if (!held) folders.started(rootFolderId, jobExternalId!, replaceIfEnded)
      held = true
      return {
        heldUntil: holdStartUntil,
        body: {
          jobExternalId,
          outcome: state.status === 'Queued' ? 'queued' : 'started',
          ...(state.status === 'Queued' ? { blockedBy: queuedBehind } : {}),
        },
      }
    },
  )
  await register(
    'GET',
    '**/api/v1/rootfolders/unmatched-results/*',
    `getLibraryImportScanResults-${name}`,
    (request) => {
      if (!isOwn(request)) return null
      if (unreachable) return UNREACHABLE
      if (unknown()) return NOT_FOUND
      const { status, items, error, errorReason, replacedBy, expiresAt, warnings, completedAt } =
        state
      // A job the server remembers only: what became of it, and no results
      if (remembered())
        return { body: { jobExternalId, status, replacedBy, errorReason, items: [] } }
      // One it holds, as the controller: every field is there, null when it has no value
      return {
        body: {
          jobExternalId,
          status,
          error: error ?? null,
          errorReason: status === 'Failed' ? (errorReason ?? DEFAULT_FAILURE_REASON) : null,
          enqueuedAt,
          completedAt: completedAt ?? null,
          expiresAt: expiresAt ?? null,
          warnings: warnings ?? [],
          items: items ?? [],
        },
      }
    },
  )
  await register(
    'GET',
    '**/api/v1/rootfolders/unmatched-jobs/*',
    `getLibraryImportScanStatus-${name}`,
    (request) => {
      if (!isOwn(request)) return null
      if (unreachable) return UNREACHABLE
      if (unknown()) return NOT_FOUND
      const { status, expiresAt, replacedBy, errorReason } = state
      // A job the server remembers only: what became of it. One it holds: where it stands, and for a
      // failed one why, as the controller does
      if (remembered()) return { body: { jobExternalId, status, replacedBy, errorReason } }
      return {
        body: {
          jobExternalId,
          status,
          expiresAt: expiresAt ?? null,
          ...(status === 'Queued' && blocker() ? { blockedBy: blocker() } : {}),
          ...(status === 'Failed' ? { errorReason: errorReason ?? DEFAULT_FAILURE_REASON } : {}),
        },
      }
    },
  )
  await register(
    'POST',
    '**/api/v1/rootfolders/unmatched-jobs/*/cancel',
    `cancelLibraryImportScan-${name}`,
    (request) => {
      if (jobExternalId === null || !request.url.endsWith(`/${jobExternalId}/cancel`)) return null
      if (unreachable) return UNREACHABLE
      if (unseenEnd) {
        state = unseenEnd
        unseenEnd = null
      }
      // As the server: a queued or running job is canceled; one that ended keeps its status, and
      // one it does not know is kept canceled (its start would be refused)
      if (unknown()) record({ status: 'Canceled' })
      else if (isActive(state.status)) state = { status: 'Canceled' }
      return { heldUntil: holdCancelUntil, body: { jobExternalId, status: state.status } }
    },
  )
  await register(
    'POST',
    '**/api/v1/rootfolders/unmatched-jobs/*/fail',
    `failLibraryImportScan-${name}`,
    (request) => {
      if (jobExternalId === null || !request.url.endsWith(`/${jobExternalId}/fail`)) return null
      if (unreachable) return UNREACHABLE
      // Only the reasons the page may send are taken
      if (!REASONS_REPORTED_BY_PAGE.has(request.body?.reason)) return FAIL_REASON_INVALID
      // As the server: the job ends failed with the page's reason, even if its start arrives later
      if (unknown()) record({ status: 'Failed', errorReason: request.body?.reason })
      else if (isActive(state.status))
        state = { status: 'Failed', errorReason: request.body?.reason }
      return { body: { jobExternalId, status: state.status } }
    },
  )
  return {
    finish: (items, options = {}) => {
      folders.completed(rootFolderId)
      state = {
        status: 'Completed',
        items,
        expiresAt: options.expiresAt ?? new Date(Date.now() + RESULTS_KEPT_MS).toISOString(),
        completedAt: new Date().toISOString(),
        warnings: options.warnings,
      }
    },
    fail: (error, errorReason = DEFAULT_FAILURE_REASON) => {
      state = { status: 'Failed', error, errorReason }
    },
    forget: () => {
      forgotten = true
    },
    cancel: () => {
      state = { status: 'Canceled' }
    },
    finishUnseen: (items) => {
      unseenEnd = {
        status: 'Completed',
        items,
        expiresAt: new Date(Date.now() + RESULTS_KEPT_MS).toISOString(),
      }
    },
    run: () => {
      state = { status: 'Processing' }
    },
    replace: (replacedBy) => {
      state = { status: 'Replaced', replacedBy }
    },
    expire: () => {
      state = { status: 'Expired' }
    },
    setUnreachable: (isUnreachable) => {
      unreachable = isUnreachable
    },
  }
}
