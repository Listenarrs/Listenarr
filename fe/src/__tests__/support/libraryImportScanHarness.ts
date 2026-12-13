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
// What the Library Import scan specs share: the mocked API and SignalR, the job ids the page makes,
// a server that answers about jobs, and the stores. A spec mocks the modules from here:
//   vi.mock('@/services/api', async () => (await import('./support/libraryImportScanHarness')).apiModule)
import { createPinia, setActivePinia } from 'pinia'
import { vi } from 'vitest'

export const scanUnmatchedFiles = vi.fn()
export const getUnmatchedResults = vi.fn()
export const getUnmatchedScanStatus = vi.fn()
export const cancelUnmatchedScan = vi.fn()
export const failUnmatchedScan = vi.fn()
export const getSavedUnmatchedFiles = vi.fn()
export const getUnmatchedJobs = vi.fn()
// The root folders the page loads (a page that did not visit Library Import has none yet)
export const getRootFolders = vi.fn()
// Start Matching's search: a test holds it to keep a matching run going
export const advancedSearch = vi.fn()

export const apiModule = {
  apiService: {
    scanUnmatchedFiles,
    getUnmatchedResults,
    getUnmatchedScanStatus,
    cancelUnmatchedScan,
    failUnmatchedScan,
    getSavedUnmatchedFiles,
    getUnmatchedJobs,
    getRootFolders,
    advancedSearch,
    // What the store's other features call when it loads
    getApplicationSettings: vi.fn().mockResolvedValue({ defaultSearchRegion: 'fr' }),
  },
}

// SignalR: disconnected unless a test connects it; every handler is kept so a test can send an
// event or a reconnection to all of them
type JobChangedPayload = {
  jobExternalId: string
  status: 'Queued' | 'Processing' | 'Replaced' | 'Expired'
  rootFolderPath?: string
  startedAt?: string
  replacedBy?: string
  blockedBy?: { rootFolderPath: string; startedAt: string }
}

export const signalR = {
  isConnected: false,
  scanComplete: new Set<(payload: { jobExternalId: string }) => void>(),
  jobChanged: new Set<(payload: JobChangedPayload) => void>(),
  connected: new Set<() => void>(),
  disconnected: new Set<() => void>(),
}

export const signalRModule = {
  signalRService: {
    get isConnected() {
      return signalR.isConnected
    },
    onUnmatchedScanComplete: (handler: (payload: { jobExternalId: string }) => void) => {
      signalR.scanComplete.add(handler)
      return () => signalR.scanComplete.delete(handler)
    },
    onUnmatchedScanJobChanged: (handler: (payload: JobChangedPayload) => void) => {
      signalR.jobChanged.add(handler)
      return () => signalR.jobChanged.delete(handler)
    },
    onConnected: (handler: () => void) => {
      signalR.connected.add(handler)
      return () => signalR.connected.delete(handler)
    },
    onDisconnected: (handler: () => void) => {
      signalR.disconnected.add(handler)
      return () => signalR.disconnected.delete(handler)
    },
  },
}

// The job external ids the page makes: job-1, job-2... in order, unless a test queues its own
const madeJobExternalIds = { queued: [] as string[], count: 0 }
export const uuidModule = {
  randomUuid: () => madeJobExternalIds.queued.shift() ?? `job-${++madeJobExternalIds.count}`,
}
export function nextJobExternalIds(...jobExternalIds: string[]) {
  madeJobExternalIds.queued.push(...jobExternalIds)
}

export const loggerModule = { logger: { debug: vi.fn() } }

export type ServerAnswer = {
  jobExternalId: string
  status: string
  expiresAt?: string | null
  replacedBy?: string
  errorReason?: string | null
  [more: string]: unknown
}

// What the server answers about a job: the status endpoint says its status (and when it expires, or
// what replaced it), the results endpoint says all of it
export function serverSays(answer: (jobExternalId: string) => ServerAnswer) {
  getUnmatchedScanStatus.mockImplementation(async (jobExternalId: string) => {
    const { status, expiresAt, replacedBy, blockedBy } = answer(jobExternalId)
    return { jobExternalId, status, expiresAt, replacedBy, blockedBy }
  })
  getUnmatchedResults.mockImplementation(async (jobExternalId: string) => answer(jobExternalId))
}

export const running = (jobExternalId: string): ServerAnswer => ({
  jobExternalId,
  status: 'Processing',
  items: [],
})
export const queued = (jobExternalId: string): ServerAnswer => ({
  jobExternalId,
  status: 'Queued',
  items: [],
})
export const unmatchedFile = (fullPath: string) => ({
  fullPath,
  sourceFiles: [fullPath],
  bookFolder: '/srv',
  relativePath: fullPath,
  title: fullPath,
  author: null,
  series: null,
  asin: null,
  format: 'MP3',
  fileCount: 1,
})
export const completed = (jobExternalId: string, ...fullPaths: string[]): ServerAnswer => ({
  jobExternalId,
  status: 'Completed',
  error: null,
  completedAt: '2026-10-21T10:42:00Z',
  expiresAt: '2099-01-01T00:00:00Z',
  warnings: [],
  items: fullPaths.map(unmatchedFile),
})
export const httpError = (status: number, body?: unknown) =>
  Object.assign(new Error(`API error: ${status}`), {
    status,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
export const networkError = () => new Error('Network error')

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, resolve, reject }
}

export const TASK_KEY = 'listenarr.libraryImport.scanTask.v2'
export const HISTORY_KEY = 'listenarr.libraryImport.scanHistory.v2'

// A scan as the page saves it
export function savedScan(extra: Record<string, unknown> = {}) {
  return {
    jobExternalId: 'job-1',
    rootFolderId: 1,
    folderName: 'Folder 1',
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    itemCount: null,
    ...extra,
  }
}
export const saveTask = (task: object) => localStorage.setItem(TASK_KEY, JSON.stringify(task))
export const saveHistory = (tasks: object[]) =>
  localStorage.setItem(HISTORY_KEY, JSON.stringify(tasks))
export const savedTask = () => JSON.parse(localStorage.getItem(TASK_KEY) ?? 'null')

export function reconnect() {
  signalR.isConnected = false
  for (const handler of [...signalR.disconnected]) handler()
  signalR.isConnected = true
  for (const handler of [...signalR.connected]) handler()
}
// The server tells a job it holds was replaced by a newer scan, or expired
export function jobChanges(
  jobExternalId: string,
  status: 'Replaced' | 'Expired',
  replacedBy?: string,
) {
  for (const handler of [...signalR.jobChanged]) handler({ jobExternalId, status, replacedBy })
}
// The server tells a job was created (Queued) or taken by its worker (Processing): the folder it
// scans and when it was enqueued come with it
export function jobStarts(
  jobExternalId: string,
  status: 'Queued' | 'Processing',
  extra: Omit<JobChangedPayload, 'jobExternalId' | 'status'> = {},
) {
  const payload = {
    jobExternalId,
    status,
    rootFolderPath: '/srv/1',
    startedAt: '2026-10-21T10:01:00Z',
    ...extra,
  }
  for (const handler of [...signalR.jobChanged]) handler(payload)
}
export function scanEnds(jobExternalId: string) {
  for (const handler of [...signalR.scanComplete]) handler({ jobExternalId })
}

// What every spec resets before a test
export function resetHarness() {
  vi.clearAllMocks()
  madeJobExternalIds.queued = []
  madeJobExternalIds.count = 0
  // The server takes the page's job external id, starts a job of its own and answers it back
  scanUnmatchedFiles.mockReset()
  scanUnmatchedFiles.mockImplementation(async (_rootFolderId: number, jobExternalId: string) => ({
    jobExternalId,
    outcome: 'started',
  }))
  failUnmatchedScan.mockReset()
  failUnmatchedScan.mockResolvedValue({ status: 'Failed' })
  cancelUnmatchedScan.mockReset()
  cancelUnmatchedScan.mockResolvedValue({ status: 'Canceled' })
  getSavedUnmatchedFiles.mockReset()
  getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })
  getUnmatchedJobs.mockReset()
  getRootFolders.mockReset()
  getRootFolders.mockResolvedValue([])
  advancedSearch.mockReset()
  advancedSearch.mockResolvedValue([])
  // A server that holds no job but the page's own
  getUnmatchedJobs.mockResolvedValue([])
  getUnmatchedScanStatus.mockReset()
  getUnmatchedResults.mockReset()
  // A job the test says nothing about is running
  serverSays(running)
  signalR.isConnected = false
  signalR.scanComplete.clear()
  signalR.jobChanged.clear()
  signalR.connected.clear()
  signalR.disconnected.clear()
  setActivePinia(createPinia())
  localStorage.clear()
  sessionStorage.clear()
  // A scan still running when a test ends must not keep polling into the next one
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
}

// A test's stores, and the timers they set, end with it
export function disposeStores(pinia: unknown) {
  const stores = (pinia as { _s?: Map<string, { $dispose(): void }> } | undefined)?._s
  for (const store of [...(stores?.values() ?? [])]) store.$dispose()
  vi.useRealTimers()
}

export async function newStore() {
  const { useLibraryImportStore } = await import('@/stores/libraryImport')
  return useLibraryImportStore()
}

// The same browser's tabs: each its own store on its own pinia, all reading the shared storage
export async function twoTabs() {
  const { useLibraryImportStore } = await import('@/stores/libraryImport')
  const firstTab = useLibraryImportStore(createPinia())
  const secondTab = useLibraryImportStore(createPinia())
  firstTab.checkScanResults()
  secondTab.checkScanResults()
  return { firstTab, secondTab }
}
export const otherTabSaved = () =>
  window.dispatchEvent(new StorageEvent('storage', { key: TASK_KEY }))
