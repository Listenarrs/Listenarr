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
import type { JobEventEnvelope } from '@/services/jobEvents/jobEventTypes'
import { createScanJobs, type FolderRef, type ScanJobChange } from '@/stores/libraryImportScanJobs'

// What the specs of the scans of a tab share: a tab on folder 1 (Incoming) and 2 (Archive), the events and
// list answers the server sends, and the tab's commands answered by the test
export const BOOT = 1_765_700_000_000
export const own = { browserId: 'browser-own', sessionId: 'tab-own' }
export const ownOtherTab = { browserId: 'browser-own', sessionId: 'tab-other' }
export const other = { browserId: 'browser-other', sessionId: 'tab-x' }

export const incoming: FolderRef = { id: 1, name: 'Incoming', path: '/incoming' }
export const archive: FolderRef = { id: 2, name: 'Archive', path: '/archive' }

export function event(
  count: number,
  payload: Record<string, unknown>,
  overrides: Partial<JobEventEnvelope> = {},
) {
  return {
    jobType: 'UnmatchedScan',
    jobExternalId: 'scan-a',
    eventId: `${BOOT}-${count}`,
    triggeredBy: null,
    origin: own,
    lastChangeBy: null,
    payload: { joinedBy: [], acknowledgedBy: null, ...payload },
    ...overrides,
  } as JobEventEnvelope
}

export const queued = (
  count = 0,
  extra: Record<string, unknown> = {},
  overrides: Partial<JobEventEnvelope> = {},
) =>
  event(
    count,
    {
      status: 'Queued',
      rootFolderPath: '/incoming',
      startedAt: '2026-12-14T10:00:00Z',
      ...extra,
    },
    overrides,
  )

export function setUp(options: { folders?: FolderRef[] } = {}) {
  // The folders the tab has: a test adds one as another browser would, then the tab reloads them
  const folders: FolderRef[] = [...(options.folders ?? [incoming, archive])]
  let reload: () => Promise<void> = async () => undefined
  const reloads = { count: 0 }
  const resyncRequests: string[] = []
  const commands: Array<{ command: string; payload: unknown }> = []
  const queries: Array<{ query: string; payload: unknown }> = []
  const answers = {
    command: new Map<string, (payload: unknown) => unknown>(),
    query: new Map<string, (payload: unknown) => unknown>(),
  }
  let ids = 0
  const jobs = createScanJobs({
    own: () => own,
    folderOfPath: (path) => folders.find((folder) => folder.path === path) ?? null,
    folderOfId: (id) => folders.find((folder) => folder.id === id) ?? null,
    reloadFolders: () => {
      reloads.count++
      return reload()
    },
    requestResync: (reason) => {
      resyncRequests.push(reason)
    },
    command: async (command, payload) => {
      commands.push({ command, payload })
      const answer = answers.command.get(command)
      if (!answer) throw new Error(`no answer for ${command}`)
      return answer(payload)
    },
    query: async (query, payload) => {
      queries.push({ query, payload })
      const answer = answers.query.get(query)
      if (!answer) throw new Error(`no answer for ${query}`)
      return answer(payload)
    },
    now: () => Date.parse('2026-12-14T10:30:00Z'),
    newJobId: () => `new-job-${++ids}`,
    storage: sessionStorage,
  })
  const changes: ScanJobChange[] = []
  jobs.onChange((change) => changes.push({ ...change, job: { ...change.job } }))
  return {
    jobs,
    commands,
    queries,
    answers,
    changes,
    folders,
    reloads,
    resyncRequests,
    onReloadFolders: (next: () => Promise<void>) => {
      reload = next
    },
  }
}

export const listed = (id: string, extra: Record<string, unknown> = {}) => ({
  jobExternalId: id,
  rootFolderPath: '/incoming',
  status: 'Completed',
  enqueuedAt: '2026-12-14T09:00:00Z',
  completedAt: '2026-12-14T09:05:00Z',
  itemCount: 2,
  eventId: `${BOOT}-4`,
  origin: other,
  joinedBy: [],
  acknowledgedBy: null,
  lastChangeBy: null,
  ...extra,
})

export const listAnswer = (
  jobs: unknown[],
  latestEventId: string | null = `${BOOT}-9`,
  bootTimestamp = BOOT,
) => ({
  jobs,
  latestEventId,
  bootTimestamp,
  eventReplayLimit: 300,
})

export const startAnswer = (extra: Record<string, unknown> = {}) => ({
  jobExternalId: 'new-job-1',
  outcome: 'started',
  blockedBy: null,
  eventId: `${BOOT}-7`,
  origin: own,
  joinedBy: [],
  acknowledgedBy: null,
  lastChangeBy: own,
  ...extra,
})

export function refusal(status: number, code: string, details?: unknown) {
  return Object.assign(new Error(code), { status, code, body: { code, details } })
}
