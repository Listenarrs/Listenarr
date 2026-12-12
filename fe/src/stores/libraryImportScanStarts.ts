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
import type { ScanTaskCore } from '@/stores/libraryImportScanTasks'
import { onScopeDispose } from 'vue'
import { apiService } from '@/services/api'
import { HTTP_NOT_FOUND } from '@/services/httpStatus'
import type { UnmatchedScanBlockedBy, UnmatchedScanStartAnswer } from '@/types'
import { endedScanPatch, serverStatusKind } from '@/utils/libraryImportScanServerState'
import { withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  type LibraryImportScanTask,
  noAnswer,
  START_MAX_TRIES,
  START_RETRY_MS,
  START_TRIES_CLEARED,
  sessionScansNewestFirst,
  startRefusal,
  UNMATCHED_SCAN_JOB_ENDED,
  UNMATCHED_SCAN_START_UNANSWERED,
} from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'
import { randomUuid } from '@/utils/uuid'

// How the server ended a job the page tried to start (the body of its 409 unmatched_scan_job_ended)
interface EndedJobAnswer {
  status?: string
  replacedBy?: string
  errorReason?: string | null
}

// The server's 409 saying the job id of a start already has an end, or null for any other error
function endedJobOf(startError: unknown): EndedJobAnswer | null {
  const failure = startError as { status?: number; body?: string } | undefined
  if (failure?.status !== 409) return null
  try {
    const body = JSON.parse(failure.body ?? '{}') as EndedJobAnswer & { code?: string }
    return body?.code === UNMATCHED_SCAN_JOB_ENDED ? body : null
  } catch {
    return null
  }
}

// Starting a scan: the start sent under the job external id the page made; a start that got no
// answer asked about and sent again, up to 5 tries; a start another tab left picked up
export function installScanStarts(core: ScanTaskCore) {
  const { scanTask, scanHistory, scanTaskActive } = core
  const { showFolder } = core.context

  // Scans a folder and shows it. One scan at a time: while a scan runs, of this folder or another,
  // whichever tab or browser started it, nothing starts (the page says a scan is already running).
  // Decided under the browser-wide lock, from the scans read fresh: two tabs clicking Scan at once
  // give one start
  async function triggerScan(id: number): Promise<boolean> {
    core.listenToServer()
    const startingScan = await withScanStateLock(() => {
      core.syncSharedState()
      if (scanTaskActive.value) {
        if (scanTask.value?.rootFolderId === id) showFolder(id)
        return null
      }
      const scanSequence = ++core.scanSequence
      showFolder(id)
      // The previous scan joins the history; saved with the new one current, below
      if (scanTask.value)
        scanHistory.value = sessionScansNewestFirst(scanTask.value, scanHistory.value)
      // The job external id is made here and saved before the request: a reload while it is on its
      // way still finds the scan (the server never runs the same start twice)
      core.setTask({
        jobExternalId: randomUuid(),
        rootFolderId: id,
        ...core.folderLabels(id),
        status: 'starting',
        startTries: 0,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
        errorReason: null,
        itemCount: null,
      })
      core.saveHistory(scanHistory.value)
      return { scanSequence, startingScanTask: scanTask.value! }
    })
    // The request goes once the lock is released: another tab waits for the decision, not the server
    if (!startingScan) return false
    await _sendStart(startingScan.scanSequence, startingScan.startingScanTask)
    return true
  }

  // The scan the page is waiting on another job for: the one it joined, or the one ahead of it
  function _waitingFor(
    reason: 'joined' | 'queued',
    blockedBy: UnmatchedScanBlockedBy | undefined,
  ): Pick<LibraryImportScanTask, 'waitingForUser'> {
    return blockedBy ? { waitingForUser: { reason, blockedBy } } : {}
  }

  // This tab got the answer that put the scan in waiting: its job id is noted (not saved)
  function _noteWaitingAnswered(
    jobExternalId: string,
    blockedBy: UnmatchedScanBlockedBy | undefined,
  ) {
    if (blockedBy) core.waitingAnsweredFor.value = jobExternalId
  }

  // Under the lock: a job of its own started for the folder (started or queued, never joined): the
  // server replaced the folder's earlier scans at that start, so they are asked about and answer
  // Replaced. The rows shown stay until the new scan ends (Start Matching goes on, as on canary)
  function _folderRestarted(folderId: number) {
    core.askFolderDoneScans(folderId)
  }

  // Under the lock: the server answered the start (or asked about it): the scan is what it says, and
  // followed from now on. It runs, or is queued behind another job, or joined the scan of its folder
  // already queued or running under another id; the page tells the user the last two
  function _startAnswered(
    startedScanTask: LibraryImportScanTask,
    answer: UnmatchedScanStartAnswer,
  ) {
    const followedJobExternalId = answer.jobExternalId
    const base = { ...startedScanTask, ...START_TRIES_CLEARED }
    if (answer.outcome === 'joined' || followedJobExternalId !== startedScanTask.jobExternalId) {
      // That scan is the page's from now on, under its id; listed once, even if this browser held
      // it. The id made at the click is kept: the page may start its own scan under it later
      scanHistory.value = scanHistory.value.filter(
        (historyScanTask) => historyScanTask.jobExternalId !== followedJobExternalId,
      )
      core.setTask({
        ...base,
        jobExternalId: followedJobExternalId,
        ownJobExternalId: startedScanTask.jobExternalId,
        status: 'running',
        joined: true,
        ..._waitingFor('joined', answer.blockedBy),
      })
      core.saveHistory(scanHistory.value)
      _noteWaitingAnswered(followedJobExternalId, answer.blockedBy)
    } else if (answer.outcome === 'queued') {
      core.setTask({ ...base, status: 'queued', ..._waitingFor('queued', answer.blockedBy) })
      _noteWaitingAnswered(followedJobExternalId, answer.blockedBy)
      _folderRestarted(startedScanTask.rootFolderId)
    } else {
      core.setTask({ ...base, status: 'running' })
      _folderRestarted(startedScanTask.rootFolderId)
    }
    core.followScan(followedJobExternalId)
  }

  // Asks the server to start the task's scan under its job external id, then follows it. A folder
  // already scanned (another tab or browser started it): the start joins that scan, which the
  // answer names, and the page follows it instead.
  async function _sendStart(scanSequence: number, startingScanTask: LibraryImportScanTask) {
    // Disposed between the decision to send and now: the start is another tab's to pick up
    if (core.disposed) return
    startsInFlight.add(startingScanTask.jobExternalId)
    let answer: UnmatchedScanStartAnswer
    try {
      answer = await apiService.scanUnmatchedFiles(
        startingScanTask.rootFolderId,
        startingScanTask.jobExternalId,
      )
    } catch (startError) {
      // Applied under the lock, on the scans read fresh: another tab may have canceled or replaced
      // the scan meanwhile
      try {
        await withScanStateLock(() => {
          core.syncSharedState()
          // Canceled meanwhile: its cancel says how it ends, whatever this answer
          if (core.disposed || scanSequence !== core.scanSequence) return
          const failedScanTask = scanTask.value
          if (
            failedScanTask?.jobExternalId !== startingScanTask.jobExternalId ||
            failedScanTask.status !== 'starting'
          )
            return
          if (noAnswer(startError)) _noAnswer(failedScanTask)
          else _startRefused(failedScanTask, startError)
        })
      } catch (lockError) {
        _lockFailed(startingScanTask, lockError)
      }
      return
    } finally {
      startsInFlight.delete(startingScanTask.jobExternalId)
    }
    if (core.disposed) return
    try {
      await withScanStateLock(() => {
        core.syncSharedState()
        if (core.disposed) return
        // Canceled while the start was on its way: its cancel stops the job this start made (a
        // start that joined another browser's scan made none, and that scan runs on)
        if (scanSequence !== core.scanSequence) return
        const startedScanTask = scanTask.value
        // Another tab got there first (it followed the scan already)
        if (
          startedScanTask?.jobExternalId !== startingScanTask.jobExternalId ||
          startedScanTask.status !== 'starting'
        )
          return
        _startAnswered(startedScanTask, answer)
      })
    } catch (lockError) {
      _lockFailed(startingScanTask, lockError)
    }
  }

  // The browser lock failed while the page decided about a starting scan: nothing was decided, and
  // no request is left on its way to ask again, so the next try is armed here (asked about, never
  // taken as an answer)
  function _lockFailed(startingScanTask: LibraryImportScanTask, lockError: unknown) {
    logger.debug('[libraryImport] Failed to decide about a starting scan:', lockError)
    _retryStartLater(startingScanTask)
  }

  // Under the lock: the server answered the start with a refusal. Its 409 saying the job already has
  // an end (a cancel or failure it kept, a purged job) is that end; any other refusal is final: the
  // scan failed, with the server's own words
  function _startRefused(failedScanTask: LibraryImportScanTask, startError: unknown) {
    const ended = endedJobOf(startError)
    if (ended) {
      _adoptEndedJob(failedScanTask, ended)
      return
    }
    const refusal = startRefusal(startError)
    core.endTask('failed', refusal.error, refusal.reason, {
      ...START_TRIES_CLEARED,
      startRefused: true,
    })
  }

  // Under the lock: the job the page tried to start already ended on the server, which says how
  function _adoptEndedJob(endedScanTask: LibraryImportScanTask, ended: EndedJobAnswer) {
    // Only a record of a job that ended without results is refused as ended (never Completed: a
    // completed job still has its results, and the start of its id is answered as started)
    const kind = serverStatusKind(ended.status)
    const patch =
      kind === 'failed'
        ? endedScanPatch(
            { kind, error: null, reason: ended.errorReason ?? 'scan-failed' },
            true,
            new Date().toISOString(),
          )
        : kind === 'canceled' || kind === 'replaced' || kind === 'expired'
          ? endedScanPatch(
              kind === 'replaced' ? { kind, replacedBy: ended.replacedBy } : { kind },
              true,
              new Date().toISOString(),
            )
          : null
    if (patch) core.setTask({ ...endedScanTask, ...START_TRIES_CLEARED, ...patch })
    else core.endTask('failed', null, 'start-failed', START_TRIES_CLEARED)
  }

  // Under the lock: the start, or the question about it, got no answer at all. After 5 tries in a
  // row the page gives up: the scan failed, and the server is told once, so a start that reaches it
  // later ends failed too, not running
  function _noAnswer(unansweredScanTask: LibraryImportScanTask) {
    const startTries = (unansweredScanTask.startTries ?? 0) + 1
    if (startTries < START_MAX_TRIES) {
      core.setTask({ ...unansweredScanTask, ...START_TRIES_CLEARED, startTries })
      _retryStartLater({ ...unansweredScanTask, startTries })
      return
    }
    core.endTask('failed', null, UNMATCHED_SCAN_START_UNANSWERED, {
      ...START_TRIES_CLEARED,
      startTries,
    })
    apiService
      .failUnmatchedScan(unansweredScanTask.jobExternalId, UNMATCHED_SCAN_START_UNANSWERED)
      .catch((failError) =>
        logger.debug(
          '[libraryImport] Failed to tell the server the start went unanswered:',
          failError,
        ),
      )
  }

  // The scans whose start (or the question about it) is on its way from this tab: not asked about
  // nor sent again meanwhile. Several at once: a canceled start may still be on its way when the
  // next one is sent
  const startsInFlight = new Set<string>()

  // A starting scan the server may or may not have received (a reload, another tab's, or a start
  // that got no answer): asked about before any new start. Known: it is that state. Unknown (404): an
  // answer, so the tries start over, and the start is sent again under the same UUID. No answer: a
  // try more, up to 5
  async function _resumeStart(startingScanTask: LibraryImportScanTask) {
    const scanSequence = core.scanSequence
    startsInFlight.add(startingScanTask.jobExternalId)
    let statusAnswer: Awaited<ReturnType<typeof apiService.getUnmatchedScanStatus>> | null = null
    let unknown = false
    try {
      statusAnswer = await apiService.getUnmatchedScanStatus(startingScanTask.jobExternalId)
    } catch (statusError) {
      unknown = (statusError as { status?: number })?.status === HTTP_NOT_FOUND
      if (!unknown) logger.debug('[libraryImport] Failed to check a starting scan:', statusError)
    }
    // Decided under the lock, on the scans read fresh: another tab may have followed, canceled or
    // replaced it meanwhile
    let sendAgain = false
    try {
      sendAgain = await withScanStateLock(() => {
        core.syncSharedState()
        const resumedScanTask = scanTask.value
        if (
          core.disposed ||
          scanSequence !== core.scanSequence ||
          resumedScanTask?.jobExternalId !== startingScanTask.jobExternalId ||
          resumedScanTask.status !== 'starting'
        )
          return false
        if (unknown) {
          core.setTask({ ...resumedScanTask, ...START_TRIES_CLEARED, startTries: 0 })
          return true
        }
        if (!statusAnswer) {
          _noAnswer(resumedScanTask)
          return false
        }
        _adoptStatus(resumedScanTask, statusAnswer)
        return false
      })
    } catch (lockError) {
      // Nothing decided: it stays starting, asked about again in a few seconds
      _lockFailed(startingScanTask, lockError)
    } finally {
      // Not on its way any more, unless sent again just below
      if (!sendAgain) startsInFlight.delete(startingScanTask.jobExternalId)
    }
    if (sendAgain) await _sendStart(scanSequence, core.scanOf(startingScanTask.jobExternalId)!)
  }

  // Under the lock: the server knows the job of a start the page was unsure about, and says what it
  // is: the scan is that from now on
  function _adoptStatus(
    resumedScanTask: LibraryImportScanTask,
    statusAnswer: Awaited<ReturnType<typeof apiService.getUnmatchedScanStatus>>,
  ) {
    const kind = serverStatusKind(statusAnswer.status)
    if (kind === 'queued' || kind === 'running' || kind === 'completed') {
      const waiting = kind === 'queued' ? _waitingFor('queued', statusAnswer.blockedBy) : {}
      core.setTask({
        ...resumedScanTask,
        ...START_TRIES_CLEARED,
        // A completed job is fetched by following it
        status: kind === 'queued' ? 'queued' : 'running',
        ...waiting,
      })
      if (kind === 'queued')
        _noteWaitingAnswered(resumedScanTask.jobExternalId, statusAnswer.blockedBy)
      // The job is the page's own, started by its start that the answer missed
      _folderRestarted(resumedScanTask.rootFolderId)
      core.followScan(resumedScanTask.jobExternalId)
      return
    }
    _adoptEndedJob(resumedScanTask, {
      status: statusAnswer.status,
      replacedBy: statusAnswer.replacedBy,
      errorReason: statusAnswer.errorReason,
    })
  }

  // A starting scan the server could not be asked about: asked again in a few seconds, until the
  // server answers or the tries run out
  let startRetryTimer: ReturnType<typeof setTimeout> | null = null

  function _retryStartLater(startingScanTask: LibraryImportScanTask) {
    if (startRetryTimer) clearTimeout(startRetryTimer)
    startRetryTimer = null
    if (core.disposed) return
    startRetryTimer = setTimeout(() => {
      startRetryTimer = null
      void _askIfNobodyDid(startingScanTask)
    }, START_RETRY_MS)
  }

  // Every tab holding a starting scan waits for the same slot, and the tries are the scan's, saved:
  // under the lock, the tab that finds nobody asking claims the slot and asks, the others wait for
  // the next one. Without it the tabs would each count a try and give up in a fraction of the time
  async function _askIfNobodyDid(waitingScanTask: LibraryImportScanTask) {
    let claimedScanTask: LibraryImportScanTask | null = null
    try {
      claimedScanTask = await withScanStateLock(() => {
        core.syncSharedState()
        const currentScanTask = scanTask.value
        if (
          core.disposed ||
          currentScanTask?.jobExternalId !== waitingScanTask.jobExternalId ||
          currentScanTask.status !== 'starting' ||
          startsInFlight.has(currentScanTask.jobExternalId)
        )
          return null
        // Another tab counted a try since this one waited, or is asking right now (a claim older
        // than a slot is a tab that closed meanwhile)
        const claimedAt = currentScanTask.startTryClaimedAt
        if (
          currentScanTask.startTries !== waitingScanTask.startTries ||
          (claimedAt !== undefined && Date.now() - claimedAt < START_RETRY_MS)
        ) {
          _retryStartLater(currentScanTask)
          return null
        }
        core.setTask({ ...currentScanTask, startTryClaimedAt: Date.now() })
        return scanTask.value
      })
    } catch (lockError) {
      // No tab claimed the try: the next slot is armed here, or no one would ask again
      logger.debug('[libraryImport] Failed to claim the next try of a starting scan:', lockError)
      _retryStartLater(waitingScanTask)
    }
    if (claimedScanTask) void _resumeStart(claimedScanTask)
  }

  function _resumeStartingScan() {
    const currentScanTask = scanTask.value
    if (
      currentScanTask?.status === 'starting' &&
      !startsInFlight.has(currentScanTask.jobExternalId)
    )
      void _resumeStart(currentScanTask)
  }

  core.sendStart = _sendStart
  core.resumeStartingScan = _resumeStartingScan
  core.retryStartLater = _retryStartLater
  onScopeDispose(() => {
    if (startRetryTimer) clearTimeout(startRetryTimer)
    startRetryTimer = null
  })
  return { triggerScan }
}
