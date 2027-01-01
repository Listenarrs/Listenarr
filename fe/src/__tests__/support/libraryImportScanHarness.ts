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
// What the Library Import scan specs share: the tab's job event service answered by a fake server (the
// commands and queries a test answers, the events it pushes), the root folders, and the stores. A spec
// mocks the modules from here:
//   vi.mock('@/services/jobEvents', async () => (await import('./support/libraryImportScanServerHarness')).jobEventsModule)
import { createPinia, setActivePinia } from 'pinia'
import { vi } from 'vitest'
import type { JobEventEnvelope, JobTypeHandler } from '@/services/jobEvents/jobEventTypes'

export const BOOT = 1_765_700_000_000
export const own = { browserId: 'browser-own', sessionId: 'tab-own' }
export const ownOtherTab = { browserId: 'browser-own', sessionId: 'tab-other' }
export const otherBrowser = { browserId: 'browser-other', sessionId: 'tab-x' }

export const identityModule = {
  getBrowserId: () => own.browserId,
  getSessionId: () => own.sessionId,
}

// The root folders the page loads
export const getRootFolders = vi.fn()
export const getApplicationSettings = vi.fn()
// Start Matching's search: a test holds it to keep a matching run going
export const advancedSearch = vi.fn()
// What the server answers, one mock per answer a test sets (the page reaches them through the job event
// service: these are the server's side of its commands and queries)
export const scanUnmatchedFiles = vi.fn()
export const cancelUnmatchedScan = vi.fn()
export const failUnmatchedScan = vi.fn()
export const getUnmatchedResults = vi.fn()
export const getSavedUnmatchedFiles = vi.fn()
export const getUnmatchedJobs = vi.fn()

export const apiModule = {
  apiService: { getRootFolders, advancedSearch, getApplicationSettings },
}

export const FOLDER_1_PATH = '/srv/1'
export const FOLDER_2_PATH = '/srv/2'
export const folders = [
  { id: 1, name: 'Folder 1', path: FOLDER_1_PATH },
  { id: 2, name: 'Folder 2', path: FOLDER_2_PATH },
  { id: 3, name: 'Folder 3', path: '/srv/3' },
  { id: 4, name: 'Folder 4', path: '/srv/4' },
  { id: 5, name: 'Folder 5', path: '/srv/5' },
]

// What the server answers to the tab's commands and queries, by name; a test sets what it needs
type Answer = (payload: unknown) => unknown
export const server = {
  commands: [] as Array<{ command: string; payload: unknown }>,
  queries: [] as Array<{ query: string; payload: unknown }>,
  commandAnswers: new Map<string, Answer>(),
  queryAnswers: new Map<string, Answer>(),
  handler: null as JobTypeHandler | null,
}

export const serviceStart = vi.fn()
export const serviceStop = vi.fn()
const fakeService = {
  registerType: (_type: string, handler: JobTypeHandler) => {
    server.handler = handler
  },
  start: serviceStart,
  stop: serviceStop,
  command: async (_type: string, command: string, payload: unknown) => {
    server.commands.push({ command, payload })
    const answer = server.commandAnswers.get(command)
    if (!answer) throw new Error(`The server did not answer the ${command} command`)
    return answer(payload)
  },
  query: async (_type: string, query: string, payload: unknown) => {
    server.queries.push({ query, payload })
    const answer = server.queryAnswers.get(query)
    if (!answer) throw new Error(`The server did not answer the ${query} query`)
    return answer(payload)
  },
}

// The other tabs of the browser: nobody answers
const internalChannel = { send: vi.fn(), onEvent: () => () => undefined, close: vi.fn() }
export const jobEventsModule = {
  getJobEventService: () => fakeService,
  getInternalChannel: () => internalChannel,
}

// The server's refusals, as the service tells them: the server's code and message
export const refusal = (code: string, message = code) => Object.assign(new Error(message), { code })

// The scan ids the page makes: job-1, job-2... in order, unless a test queues its own
const madeIds = { queued: [] as string[], count: 0 }
export const uuidModule = {
  randomUuid: () => madeIds.queued.shift() ?? `job-${++madeIds.count}`,
}
export function nextJobExternalIds(...ids: string[]) {
  madeIds.queued.push(...ids)
}

export const loggerModule = { logger: { debug: vi.fn() } }

let eventCount = 0
// An event of the server about a scan (an envelope), the next one of the boot
export function scanEvent(
  jobExternalId: string,
  payload: Record<string, unknown>,
  overrides: Partial<JobEventEnvelope> = {},
): JobEventEnvelope {
  return {
    jobType: 'UnmatchedScan',
    jobExternalId,
    eventId: `${BOOT}-${eventCount++}`,
    triggeredBy: null,
    origin: own,
    lastChangeBy: null,
    payload: { joinedBy: [], acknowledgedBy: null, ...payload },
    ...overrides,
  } as JobEventEnvelope
}

export const queuedEvent = (id: string, extra: Record<string, unknown> = {}, o = {}) =>
  scanEvent(
    id,
    {
      status: 'Queued',
      rootFolderPath: FOLDER_1_PATH,
      startedAt: '2026-10-21T10:00:00Z',
      ...extra,
    },
    o,
  )
export const runningEvent = (id: string, extra: Record<string, unknown> = {}, o = {}) =>
  scanEvent(id, { status: 'Processing', ...extra }, o)
export const completedEvent = (
  id: string,
  count = 0,
  extra: Record<string, unknown> = {},
  o = {},
) => scanEvent(id, { status: 'Completed', count, ...extra }, o)
export const failedEvent = (id: string, extra: Record<string, unknown> = {}, o = {}) =>
  scanEvent(id, { status: 'Failed', ...extra }, o)
export const canceledEvent = (id: string, o = {}) => scanEvent(id, { status: 'Canceled' }, o)

// The server tells the tab an event
export function serverPushes(...events: JobEventEnvelope[]) {
  for (const event of events) server.handler!.applyEvent(event)
}

// The answer of a start: the server's own account of it
export function startAnswer(jobExternalId: string, extra: Record<string, unknown> = {}) {
  return {
    jobExternalId,
    outcome: 'started',
    blockedBy: null,
    eventId: `${BOOT}-${eventCount++}`,
    origin: own,
    joinedBy: [],
    acknowledgedBy: null,
    lastChangeBy: own,
    ...extra,
  }
}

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

// What a scan's results and a folder's saved results answer
export const resultsOf = (...fullPaths: string[]) => ({
  status: 'Completed',
  completedAt: '2026-10-21T10:42:00Z',
  warnings: [],
  items: fullPaths.map(unmatchedFile),
})
export const savedResultsOf = (lastScannedAt: string | null, ...fullPaths: string[]) => ({
  rootFolderId: 1,
  lastScannedAt,
  warnings: [],
  items: fullPaths.map(unmatchedFile),
})

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, resolve, reject }
}

// The commands the tab sent, by name
export const sentCommands = (command: string) =>
  server.commands.filter((sent) => sent.command === command).map((sent) => sent.payload)

// What every spec resets before a test
export function resetHarness() {
  vi.clearAllMocks()
  madeIds.queued = []
  madeIds.count = 0
  eventCount = 0
  server.commands = []
  server.queries = []
  server.commandAnswers.clear()
  server.queryAnswers.clear()
  server.handler = null
  // The server takes the page's scan id, starts a scan of its own and answers it back
  scanUnmatchedFiles.mockReset()
  scanUnmatchedFiles.mockImplementation(async (_rootFolderId: number, jobExternalId: string) => ({
    jobExternalId,
    outcome: 'started',
  }))
  cancelUnmatchedScan.mockReset()
  cancelUnmatchedScan.mockResolvedValue({ status: 'Canceled' })
  failUnmatchedScan.mockReset()
  failUnmatchedScan.mockResolvedValue({ status: 'Failed' })
  // A server with no scan, and no saved results
  getUnmatchedJobs.mockReset()
  getUnmatchedJobs.mockResolvedValue([])
  getSavedUnmatchedFiles.mockReset()
  getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })
  getUnmatchedResults.mockReset()
  answerAbout = () => ({})
  seededScans.length = 0
  // A scan that ends has its results: none unless a test says otherwise
  getUnmatchedResults.mockResolvedValue(resultsOf())
  server.commandAnswers.set('start', async (payload) => {
    const { rootFolderId, jobExternalId } = payload as {
      rootFolderId: number
      jobExternalId: string
    }
    const answered = (await scanUnmatchedFiles(rootFolderId, jobExternalId)) as {
      jobExternalId: string
    }
    return { ...startAnswer(answered.jobExternalId), ...answered }
  })
  server.commandAnswers.set('cancel', async (payload) => {
    const { jobExternalId } = payload as { jobExternalId: string }
    const answered = (await cancelUnmatchedScan(jobExternalId)) as { status: string }
    return { ...startAnswer(jobExternalId), ...answered }
  })
  server.commandAnswers.set('fail', async (payload) => {
    const { jobExternalId } = payload as { jobExternalId: string }
    const answered = (await failUnmatchedScan(jobExternalId)) as { status: string }
    return { ...startAnswer(jobExternalId), ...answered }
  })
  server.commandAnswers.set('acknowledge', (payload) =>
    startAnswer((payload as { jobExternalId: string }).jobExternalId, { acknowledgedBy: own }),
  )
  server.queryAnswers.set('list', async () => ({
    jobs: await getUnmatchedJobs(),
    latestEventId: null,
    bootTimestamp: BOOT,
    eventReplayLimit: 300,
  }))
  server.queryAnswers.set('folderResults', (payload) =>
    getSavedUnmatchedFiles((payload as { rootFolderId: number }).rootFolderId),
  )
  server.queryAnswers.set('results', (payload) =>
    getUnmatchedResults((payload as { jobExternalId: string }).jobExternalId),
  )
  getRootFolders.mockReset()
  getRootFolders.mockResolvedValue(folders)
  getApplicationSettings.mockReset()
  getApplicationSettings.mockResolvedValue({ defaultSearchRegion: 'fr' })
  advancedSearch.mockReset()
  advancedSearch.mockResolvedValue([])
  setActivePinia(createPinia())
  localStorage.clear()
  sessionStorage.clear()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
}

// A test's stores, and the timers they set, end with it
export function disposeStores(pinia: unknown) {
  const stores = (pinia as { _s?: Map<string, { $dispose(): void }> } | undefined)?._s
  for (const store of [...(stores?.values() ?? [])]) store.$dispose()
  vi.useRealTimers()
}

// The page with its root folders loaded and the scans fetched, as it is after opening
export async function newStore() {
  const { useRootFoldersStore } = await import('@/stores/rootFolders')
  const { useLibraryImportStore } = await import('@/stores/libraryImport')
  const { useScanJobsStore } = await import('@/stores/scanJobs')
  await useRootFoldersStore().load()
  const store = useLibraryImportStore()
  useScanJobsStore()
  return store
}

// The scans the server lists, fetched as the tab does at its start and after a reconnection or restart
export async function reconnect() {
  await server.handler!.resync(() => true)
}

// What the server answers about a scan's results (and its end): the page reads the results when the scan
// completed; the end event says how it ended
let answerAbout: (jobExternalId: string) => Record<string, unknown> = () => ({})
export function serverSays(answer: (jobExternalId: string) => unknown) {
  answerAbout = answer as typeof answerAbout
  getUnmatchedResults.mockImplementation(async (jobExternalId: string) => answer(jobExternalId))
}
export const running = (jobExternalId: string) => ({
  jobExternalId,
  status: 'Processing',
  items: [],
})
export const queued = (jobExternalId: string) => ({ jobExternalId, status: 'Queued', items: [] })
export const completed = (jobExternalId: string, ...fullPaths: string[]) => ({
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

// The server tells a scan ended, as serverSays says it ended (completed unless it says otherwise)
export function scanEnds(jobExternalId: string, count?: number, origin = otherBrowser) {
  const said = answerAbout(jobExternalId) as {
    status?: string
    error?: string | null
    errorReason?: string | null
    replacedBy?: string
    items?: unknown[]
  }
  const overrides = { origin }
  if (said.status === 'Failed')
    serverPushes(
      failedEvent(jobExternalId, { error: said.error, errorReason: said.errorReason }, overrides),
    )
  else if (said.status === 'Canceled')
    serverPushes(
      canceledEvent(jobExternalId, { ...overrides, triggeredBy: origin, lastChangeBy: origin }),
    )
  else if (said.status === 'Replaced')
    serverPushes(
      scanEvent(jobExternalId, { status: 'Replaced', replacedBy: said.replacedBy }, overrides),
    )
  else if (said.status === 'Expired')
    serverPushes(scanEvent(jobExternalId, { status: 'Expired' }, overrides))
  else serverPushes(completedEvent(jobExternalId, count ?? said.items?.length ?? 0, {}, overrides))
}

// The server tells a job of folder 1 was created (Queued) or taken by its worker (Processing)
export function jobStarts(
  jobExternalId: string,
  status: 'Queued' | 'Processing',
  extra: { rootFolderPath?: string; startedAt?: string; blockedBy?: unknown } = {},
  origin: typeof own | null = otherBrowser,
) {
  const payload = {
    rootFolderPath: FOLDER_1_PATH,
    startedAt: '2026-10-21T10:01:00Z',
    ...extra,
  }
  serverPushes(
    status === 'Queued'
      ? queuedEvent(jobExternalId, payload, { origin })
      : runningEvent(jobExternalId, payload, { origin }),
  )
}

// The server tells a job it holds was replaced by a newer scan, or expired
export function jobChanges(
  jobExternalId: string,
  status: 'Replaced' | 'Expired',
  replacedBy?: string,
) {
  serverPushes(scanEvent(jobExternalId, { status, replacedBy }, { origin: null }))
}

// The scans the server holds, as an earlier page left them: listed to the tab the next time it fetches
// its scans (a scan another browser ran when startedElsewhere says so)
const seededScans: Array<Record<string, unknown>> = []
const SERVER_STATUS: Record<string, string> = {
  starting: 'Queued',
  queued: 'Queued',
  running: 'Processing',
  canceling: 'Processing',
  done: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
  replaced: 'Replaced',
  expired: 'Expired',
}
export function savedScan(extra: Record<string, unknown> = {}) {
  return {
    jobExternalId: 'job-1',
    rootFolderId: 1,
    folderName: 'Folder 1',
    status: 'running',
    startedAt: '2026-10-21T10:00:00Z',
    finishedAt: null,
    error: null,
    itemCount: null,
    ...extra,
  }
}
function seed(task: Record<string, unknown>) {
  seededScans.push({
    jobExternalId: task.jobExternalId,
    rootFolderPath: task.rootFolderId === 2 ? FOLDER_2_PATH : FOLDER_1_PATH,
    status: SERVER_STATUS[task.status as string],
    enqueuedAt: task.startedAt,
    completedAt: task.finishedAt ?? null,
    itemCount: task.itemCount ?? null,
    errorReason: task.errorReason ?? null,
    replacedBy: task.replacedBy ?? null,
    origin: task.startedElsewhere ? otherBrowser : own,
    joinedBy: task.joined ? [own] : [],
    blockedBy: (task.waitingForUser as { blockedBy?: unknown } | undefined)?.blockedBy ?? null,
    // From an earlier moment of the server's life: every event the test pushes is newer
    eventId: `${BOOT - 1}-${seededScans.length}`,
    acknowledgedBy: null,
    lastChangeBy: null,
  })
  getUnmatchedJobs.mockResolvedValue([...seededScans])
}
export const saveTask = (task: Record<string, unknown>) => seed(task)
export const saveHistory = (tasks: Array<Record<string, unknown>>) => tasks.forEach(seed)
