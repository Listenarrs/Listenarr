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
// What the specs that mount the pages share when they need no job event service: the tab's scan model as
// a plain reactive list a test fills, with the requests about it as mocks
import { reactive } from 'vue'
import { vi } from 'vitest'
import type { ScanJob } from '@/stores/libraryImportScanJobs'
import type { LibraryImportScanTask } from '@/utils/libraryImportScanTask'

export const OWN_ORIGIN = { browserId: 'browser-own', sessionId: 'tab-own' }
export const OTHER_ORIGIN = { browserId: 'browser-other', sessionId: 'tab-x' }

export const scanJobsFake = reactive({
  jobs: [] as ScanJob[],
  jobOf: (id: string) => scanJobsFake.jobs.find((job) => job.jobExternalId === id),
  onChange: () => () => undefined,
  onResynced: () => () => undefined,
  onSignedOut: () => () => undefined,
  whenSynced: async () => undefined,
  start: vi.fn(),
  cancel: vi.fn(async () => undefined),
  acknowledge: vi.fn(async () => undefined),
  fail: vi.fn(async () => undefined),
  folderResults: vi.fn(async () => ({ items: [], lastScannedAt: null })),
  results: vi.fn(),
  startSyncing: vi.fn(),
})

export const scanJobsModule = { useScanJobsStore: () => scanJobsFake }
export const identityModule = {
  getBrowserId: () => OWN_ORIGIN.browserId,
  getSessionId: () => OWN_ORIGIN.sessionId,
}

// A scan as the model holds it: running, started by this browser, of folder 1 unless said
export function scanJob(overrides: Partial<ScanJob> = {}): ScanJob {
  return {
    jobExternalId: 'scan-a',
    rootFolderId: 1,
    rootFolderPath: '/srv/1',
    status: 'running',
    startedAt: '2026-12-11T23:00:00Z',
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
    origin: OWN_ORIGIN,
    joinedBy: [],
    acknowledgedBy: null,
    lastChangeBy: null,
    eventId: '1-1',
    canceling: false,
    ...overrides,
  }
}

const STATUS_OF_TASK: Record<string, ScanJob['status']> = {
  starting: 'queued',
  queued: 'queued',
  running: 'running',
  canceling: 'running',
  done: 'done',
  failed: 'failed',
  canceled: 'canceled',
  replaced: 'replaced',
  expired: 'expired',
}

// A scan as the page shows it, turned into the scan the model would hold for it
function jobOfTask(task: Partial<LibraryImportScanTask>): ScanJob {
  const another = !!task.startedElsewhere || !!task.joined
  return scanJob({
    jobExternalId: task.jobExternalId ?? 'scan-a',
    rootFolderId: task.rootFolderId ?? 1,
    rootFolderPath: `/srv/${task.rootFolderId ?? 1}`,
    status: STATUS_OF_TASK[task.status ?? 'running'],
    canceling: task.status === 'canceling',
    startedAt: task.startedAt ?? '2026-10-21T10:40:00Z',
    finishedAt: task.finishedAt ?? null,
    itemCount: task.itemCount ?? null,
    error: task.error ?? null,
    errorReason: task.errorReason ?? null,
    replacedBy: task.replacedBy ?? null,
    // The scan ahead of it: waiting for the user, or already ended (its worker still inside it)
    blockedBy: task.waitingForStop
      ? {
          rootFolderPath: '/srv/9',
          startedAt: '2026-10-21T10:30:00Z',
          endedAs: task.waitingForStop.endedAs,
        }
      : (task.waitingForUser?.blockedBy ?? null),
    waitedBehind: task.waitedBehind ?? null,
    foundAtOpen: task.foundAtOpenActive !== undefined,
    settledAutomatically: !!task.resolvedAutomatically,
    origin: another ? OTHER_ORIGIN : OWN_ORIGIN,
    joinedBy: task.joined ? [OWN_ORIGIN] : [],
    // Whose cancel it was, as the page words it
    lastChangeBy:
      task.errorReason === 'canceled-elsewhere'
        ? OTHER_ORIGIN
        : task.errorReason === 'canceled-other-tab'
          ? { ...OWN_ORIGIN, sessionId: 'tab-other' }
          : null,
  })
}

// What the page shows as its current scan, and as its history: the scans of the model, the current one
// first (this browser's latest own scan is the page's current one)
let currentJob: ScanJob | null = null
let historyJobs: ScanJob[] = []
const publish = () => {
  scanJobsFake.jobs = [...(currentJob ? [currentJob] : []), ...historyJobs]
}
export function setScanTask(task: Partial<LibraryImportScanTask> | null) {
  currentJob = task ? jobOfTask(task) : null
  publish()
}
export function setScanHistory(tasks: Array<Partial<LibraryImportScanTask>>) {
  historyJobs = tasks.map((task) => jobOfTask({ startedElsewhere: true, ...task }))
  publish()
}
export function clearScans() {
  // A test may make the first fetch of the scans late: the next one finds it at once
  scanJobsFake.whenSynced = async () => undefined
  scanJobsFake.folderResults = vi.fn(async () => ({ items: [], lastScannedAt: null }))
  currentJob = null
  historyJobs = []
  publish()
}
