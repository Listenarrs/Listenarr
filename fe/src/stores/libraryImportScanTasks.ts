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
import { installResultsStaging } from '@/stores/libraryImportResultsStaging'
import { installResultsGone } from '@/stores/libraryImportResultsGone'
import { installSeenResults } from '@/stores/libraryImportSeenResults'
import { computed, onScopeDispose, ref } from 'vue'
import { useHiddenKeys } from '@/composables/useHiddenKeys'
import { getBrowserId, getSessionId } from '@/services/jobEvents/jobEventIdentity'
import { ScanStartRefused, type ScanJob } from '@/stores/libraryImportScanJobs'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useScanJobsStore } from '@/stores/scanJobs'
import { ERASED_JOBS_STORAGE_KEY } from '@/utils/jobDisplay'
import { canceledFrom, isStarterTab, scanTag } from '@/utils/libraryImportScanJobActors'
import {
  SCAN_CANCELED_ELSEWHERE,
  SCAN_CANCELED_HERE,
  SCAN_CANCELED_OTHER_TAB,
} from '@/utils/libraryImportScanFailure'
import { announceSettledScan } from '@/utils/libraryImportScanNotices'
import {
  isActiveScanStatus,
  type LibraryImportScanTask,
  SCAN_END_UNREADABLE_MESSAGE,
  scanOrderTime,
  START_FAILED_MESSAGE,
  UNMATCHED_SCAN_FOLDER_INACCESSIBLE,
  UNMATCHED_SCAN_START_UNANSWERED,
} from '@/utils/libraryImportScanTask'
import { logger } from '@/utils/logger'
import { randomUuid } from '@/utils/uuid'

export type { ScanTaskContext, ScanTaskCore } from '@/stores/libraryImportScanTaskTypes'
import type { ScanTaskContext, ScanTaskCore } from '@/stores/libraryImportScanTaskTypes'

// The server's refusal that has no words the page can show in place of its own
const START_REFUSED_REASON = 'start-failed'
// The reason of a failed scan the server gave none for
const SCAN_FAILED_REASON = 'scan-failed'

// A start the page sent that the server has not answered yet
interface StartingScan {
  jobExternalId: string
  rootFolderId: number
  startedAt: string
  startedAfter: string | null
  // The user canceled meanwhile: the cancel goes once the server answers which scan it is
  cancelRequested: boolean
}

// The scans of this browser's tab, for the libraryImport store: views of the tab's scan model (the
// server's events and answers), started, canceled and answered through it. The current scan is this
// browser's latest own scan (started or joined by any of its tabs): every tab of the browser shows the
// same one; the history holds the others. Nothing is kept or synced here: the server is the truth
export function createScanTasks(context: ScanTaskContext) {
  const scanJobs = useScanJobsStore()
  const rootFolders = useRootFoldersStore()
  const erased = useHiddenKeys(ERASED_JOBS_STORAGE_KEY)
  const own = () => ({ browserId: getBrowserId(), sessionId: getSessionId() })

  // What only this tab knows: its start waiting for an answer, a start that ended failed (the server
  // made no scan of it), and the scans whose results could not be read
  const starting = ref<StartingScan | null>(null)
  const failedStart = ref<LibraryImportScanTask | null>(null)
  const unreadable = ref<string[]>([])
  // The scans whose results are on their way to the rows: they are running for the page until then
  const awaitingResults = ref<string[]>([])
  // When the server says the scan finished, from its results: the rows carry that time, so the page can
  // tell the rows are this scan's
  const finishedByResults = ref<Record<string, string>>({})
  // Moves at every sign-out: a start begun before it is the previous user's, and ends silently
  let userSession = 0

  function folderLabels(folderId: number) {
    const folder = rootFolders.folders.find((rootFolder) => rootFolder.id === folderId)
    return {
      folderName: folder ? folder.name || folder.path : null,
      folderPath: folder ? folder.path : null,
    }
  }

  const tagOf = (job: ScanJob) => scanTag(job, own())
  const isActiveJob = (job: ScanJob) => job.status === 'queued' || job.status === 'running'

  // Whose cancel ended the scan: this tab's (or the server's own), another tab's of this browser, or
  // another browser's
  function canceledReasonOf(job: ScanJob) {
    const from = canceledFrom(job.lastChangeBy, own())
    if (from === 'another browser') return SCAN_CANCELED_ELSEWHERE
    return from === 'another tab' ? SCAN_CANCELED_OTHER_TAB : SCAN_CANCELED_HERE
  }

  // Why the scan ended without results: the server's reason (a failure with none is a plain failure), or
  // whose cancel it was
  function errorReasonOf(job: ScanJob) {
    if (job.status === 'canceled') return canceledReasonOf(job)
    return job.status === 'failed' ? (job.errorReason ?? SCAN_FAILED_REASON) : job.errorReason
  }

  function taskOf(job: ScanJob): LibraryImportScanTask {
    const tag = tagOf(job)
    const active = isActiveJob(job)
    const status = unreadable.value.includes(job.jobExternalId)
      ? 'failed'
      : job.canceling
        ? 'canceling'
        : awaitingResults.value.includes(job.jobExternalId)
          ? 'running'
          : job.status
    // It waits for the user: queued behind another job, nobody answered, and this browser started it
    // (a scan that joined another browser's waits for nobody)
    const queuedBehind =
      job.status === 'queued' && job.blockedBy && !job.acknowledgedBy && !job.canceling
        ? tag === 'This browser'
        : false
    const endedBlocker = queuedBehind ? job.blockedBy!.endedAs : undefined
    const waiting = queuedBehind && !endedBlocker
    return {
      jobExternalId: job.jobExternalId,
      rootFolderId: job.rootFolderId,
      ...folderLabels(job.rootFolderId),
      status,
      startedAt: job.startedAt,
      finishedAt: finishedByResults.value[job.jobExternalId] ?? job.finishedAt,
      error: unreadable.value.includes(job.jobExternalId) ? SCAN_END_UNREADABLE_MESSAGE : job.error,
      errorReason: errorReasonOf(job),
      itemCount: job.itemCount,
      ...(job.replacedBy ? { replacedBy: job.replacedBy } : {}),
      ...(tag === 'Joined' ? { joined: true } : {}),
      ...(job.waitedBehind ? { waitedBehind: job.waitedBehind } : {}),
      ...(tag === 'Another browser' ? { startedElsewhere: true } : {}),
      ...(job.foundAtOpen ? { foundAtOpenActive: active } : {}),
      ...(waiting
        ? { waitingForUser: { reason: 'queued' as const, blockedBy: job.blockedBy! } }
        : {}),
      ...(endedBlocker ? { waitingForStop: { endedAs: endedBlocker } } : {}),
      ...(job.settledAutomatically ? { resolvedAutomatically: 'started-after-wait' as const } : {}),
    }
  }

  // The scans the user did not erase, newest started first (the model's order)
  const shownJobs = computed(() =>
    scanJobs.jobs.filter((job) => !erased.keys.value.includes(job.jobExternalId)),
  )
  // This browser's own latest scan, started or joined by any of its tabs
  const currentJob = computed(() => shownJobs.value.find((job) => tagOf(job) !== 'Another browser'))

  // The start of this tab that failed, until this browser has a newer scan
  const failedStartShown = computed(() => {
    const failed = failedStart.value
    const current = currentJob.value
    if (!failed) return null
    return !current || scanOrderTime(failed) >= scanOrderTime(current) ? failed : null
  })
  // The page shows its own start (on its way, or failed) in place of the scan of the model, which then
  // goes to the history
  const currentShown = computed(() =>
    starting.value || failedStartShown.value ? null : currentJob.value,
  )

  const scanTask = computed<LibraryImportScanTask | null>(() => {
    if (starting.value) {
      const { jobExternalId, rootFolderId, startedAt, startedAfter, cancelRequested } =
        starting.value
      return {
        jobExternalId,
        rootFolderId,
        ...folderLabels(rootFolderId),
        status: cancelRequested ? 'canceling' : 'starting',
        startedAt,
        startedAfter,
        finishedAt: null,
        error: null,
        itemCount: null,
      }
    }
    if (failedStartShown.value) return failedStartShown.value
    return currentJob.value ? taskOf(currentJob.value) : null
  })

  // The scans that came before it, and those of other browsers, newest first
  const scanHistory = computed(() =>
    shownJobs.value
      .filter((job) => job.jobExternalId !== currentShown.value?.jobExternalId)
      .map(taskOf),
  )

  const scanTaskActive = computed(() => isActiveScanStatus(scanTask.value?.status))

  // The scan this tab's own start answer put in waiting (joined or queued): only this tab tells the
  // user so beyond the page itself (a toast, once). The server says which tab started it
  const waitingAnsweredFor = computed(() => {
    const waiting = scanTask.value
    const job = waiting ? scanJobs.jobOf(waiting.jobExternalId) : undefined
    return waiting?.waitingForUser && job && isStarterTab(job, own()) ? waiting.jobExternalId : null
  })

  // Another browser's scan of the folder shown is running (or being canceled): the folder reads
  // "Scanning…" like a joined scan, though the scan is in the history, not the page's current one
  const elsewhereScanning = computed(() =>
    scanHistory.value.some(
      (historyScanTask) =>
        historyScanTask.startedElsewhere &&
        historyScanTask.rootFolderId === context.rootFolderId.value &&
        isActiveScanStatus(historyScanTask.status),
    ),
  )

  const scanStatus = computed<'idle' | 'scanning' | 'done'>(() => {
    if (scanTaskActive.value && scanTask.value?.rootFolderId === context.rootFolderId.value)
      return 'scanning'
    if (elsewhereScanning.value) return 'scanning'
    return context.resultsLoaded.value ? 'done' : 'idle'
  })

  const core = {
    context,
    scanJobs,
    scanTask,
    scanHistory,
    disposed: false,
    folderIsBeingScanned: (folderId: number, task: LibraryImportScanTask | null = scanTask.value) =>
      task?.rootFolderId === folderId && isActiveScanStatus(task.status),
    folderLabels,
  } as ScanTaskCore

  // ─── Starting and canceling ──────────────────────────────────────────────

  // Scans a folder and shows it. One scan at a time for this browser: while its scan runs, nothing
  // starts (the page says a scan is already running). Another browser's scan does not stop it: the
  // server queues the start behind it, or joins it
  async function triggerScan(folderId: number): Promise<boolean> {
    if (scanTaskActive.value) {
      if (scanTask.value?.rootFolderId === folderId) context.showFolder(folderId)
      return false
    }
    context.showFolder(folderId)
    failedStart.value = null
    const jobExternalId = randomUuid()
    const startedAt = new Date().toISOString()
    const startedAfter = scanJobs.jobs[0]?.startedAt ?? null
    const start = { jobExternalId, rootFolderId: folderId, startedAt, startedAfter }
    starting.value = { ...start, cancelRequested: false }
    const startedBy = userSession
    try {
      const { outcome, job } = await scanJobs.start(folderId, jobExternalId)
      if (startedBy !== userSession) return true
      // A start that joined another browser's scan made none of its own: that scan runs on; one answered with
      // the end of its scan has nothing left to cancel
      if (starting.value?.cancelRequested && outcome !== 'joined' && outcome !== 'ended')
        void scanJobs.cancel(job.jobExternalId).catch(logCancelFailure)
    } catch (startError) {
      // The user signed out meanwhile: the start was theirs, nothing is said of it and the server of the
      // next session is not told
      if (startedBy === userSession) failedStart.value = failedStartOf(start, startError)
    } finally {
      if (startedBy === userSession) starting.value = null
    }
    return true
  }

  function failedStartOf(
    start: Omit<StartingScan, 'cancelRequested'>,
    startError: unknown,
  ): LibraryImportScanTask {
    const { jobExternalId } = start
    const base = {
      ...start,
      ...folderLabels(start.rootFolderId),
      status: 'failed' as const,
      finishedAt: new Date().toISOString(),
      itemCount: null,
    }
    if (startError instanceof ScanStartRefused) {
      return {
        ...base,
        error: startError.message || START_FAILED_MESSAGE,
        errorReason:
          startError.code === 'root_folder_scan_unavailable'
            ? UNMATCHED_SCAN_FOLDER_INACCESSIBLE
            : START_REFUSED_REASON,
        startRefused: true,
      }
    }
    // No answer after the service tried again: the server may still have got the start, so it is told
    // the page gave up, and the scan ends failed there too
    scanJobs
      .fail(jobExternalId, UNMATCHED_SCAN_START_UNANSWERED)
      .catch((failError) =>
        logger.debug(
          '[libraryImport] Failed to tell the server the start went unanswered:',
          failError,
        ),
      )
    return { ...base, error: null, errorReason: UNMATCHED_SCAN_START_UNANSWERED }
  }

  const logCancelFailure = (cancelError: unknown) =>
    logger.debug('[libraryImport] Failed to cancel the scan:', cancelError)

  // Stops a scan on the server: it is canceling until the server's event says how it ended
  async function cancelScan(jobExternalId?: string) {
    const target = jobExternalId ?? scanTask.value?.jobExternalId
    if (!target) return
    if (starting.value?.jobExternalId === target) {
      starting.value.cancelRequested = true
      return
    }
    const job = scanJobs.jobOf(target)
    if (!job || !isActiveJob(job) || job.canceling) return
    await scanJobs.cancel(target).catch(logCancelFailure)
  }

  // The user answered "Queue my scan": the server records it, and the next event tells every tab
  async function stopWaitingForUser(jobExternalId: string) {
    await scanJobs
      .acknowledge(jobExternalId)
      .catch((answerError) =>
        logger.debug('[libraryImport] Failed to answer the wait:', answerError),
      )
  }

  // ─── What a change of a scan does to the rows ────────────────────────────

  const seen = installSeenResults(core)
  const { resultsArea, resultsContent, resultsReveal, resultsGoneFolderId, resultsBeingApplied } =
    installResultsStaging(core, seen)
  installResultsGone(core, resultsBeingApplied)

  // The scan's results are asked only by a tab that shows its folder: the others have nothing to
  // write them to (the server keeps them for when it is shown)
  async function writeResults(job: ScanJob): Promise<boolean> {
    try {
      const response = await scanJobs.results(job.jobExternalId)
      const finishedAt = response.completedAt ?? new Date().toISOString()
      finishedByResults.value = { ...finishedByResults.value, [job.jobExternalId]: finishedAt }
      context.showScanResults(job.rootFolderId, response, finishedAt)
      return true
    } catch (resultsError) {
      logger.debug('[libraryImport] Failed to read the results of a scan:', resultsError)
      unreadable.value = [...unreadable.value, job.jobExternalId]
      return false
    }
  }

  async function ownScanEnded(job: ScanJob) {
    if (context.rootFolderId.value !== job.rootFolderId) return
    // Running for the page until its rows are there: it never shows done without them
    awaitingResults.value = [...awaitingResults.value, job.jobExternalId]
    await writeResults(job)
    awaitingResults.value = awaitingResults.value.filter((id) => id !== job.jobExternalId)
  }

  // Another browser's scan (or another tab's, not the current one) completed: the folder's saved
  // results are the newer ones. The staging loads them once the user can be shown the change, or at
  // once when nobody sees the page; Start Matching's rows are left alone until it ends
  function otherScanEnded() {
    core.noticeNewerResults()
  }

  const stopListening = [
    // What this tab knew of the previous user's starts and results is not the next user's
    scanJobs.onSignedOut(() => {
      userSession++
      starting.value = null
      failedStart.value = null
      unreadable.value = []
      awaitingResults.value = []
      finishedByResults.value = {}
    }),
    scanJobs.onChange(({ job, before }) => {
      const wasDone = before?.status === 'done'
      if (job.status === 'done' && !wasDone && !job.foundAtOpen) {
        if (job.jobExternalId === currentJob.value?.jobExternalId) void ownScanEnded(job)
        else otherScanEnded()
      }
      // The server dropped the results the rows may come from: it says whether it still has them
      const droppedStatus = job.status === 'replaced' || job.status === 'expired'
      if (
        wasDone &&
        droppedStatus &&
        context.rootFolderId.value === job.rootFolderId &&
        !core.folderIsBeingScanned(job.rootFolderId)
      )
        void core.recheckShownFolder({ replaced: job.status === 'replaced' })
      // Started by itself once the job ahead ended, nobody having answered: only the tab that started
      // the scan says so, and not when Library Import shows the folder (its wheel says it). Nor when the
      // job ahead had ended already: the scan only waited for its worker to leave, nobody had a choice
      if (
        job.settledAutomatically &&
        before &&
        !before.settledAutomatically &&
        !before.blockedBy?.endedAs &&
        isStarterTab(job, own()) &&
        !(core.isSeen() && context.rootFolderId.value === job.rootFolderId)
      )
        announceSettledScan(folderLabels(job.rootFolderId).folderName, 'started-after-wait')
    }),
    // The scans are as the server has them after a reconnection or a restart: the rows shown too
    scanJobs.onResynced((first) => {
      // The first fetch is the tab opening: the folder's results were just asked
      if (first) return
      // What the server holds may be newer than the rows shown: a scan that ended meanwhile, or none left
      void core.recheckShownFolder()
      core.noticeNewerResults()
    }),
  ]
  const shown = () => {
    if (!document.hidden) void core.recheckShownFolder()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', shown)
  onScopeDispose(() => {
    core.disposed = true
    stopListening.forEach((stop) => stop())
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', shown)
  })

  return {
    resultsArea,
    resultsContent,
    resultsReveal,
    resultsGoneFolderId,
    setPageShown: seen.setPageShown,
    resultsSeen: seen.resultsSeen,
    scanTask,
    scanHistory,
    scanTaskActive,
    scanStatus,
    elsewhereScanning,
    waitingAnsweredFor,
    triggerScan,
    cancelScan,
    stopWaitingForUser,
  }
}
