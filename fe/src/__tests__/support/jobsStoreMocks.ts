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
import { vi } from 'vitest'
import { reactive } from 'vue'
import type { ScanJob } from '@/stores/libraryImportScanJobs'

// What the specs of the job log replace the scan model, the tab's identity, the channel to the other tabs, the
// folders and Library Import with, and the scans they build

export const own = { browserId: 'browser-own', sessionId: 'tab-own' }
export const ownOtherTab = { browserId: 'browser-own', sessionId: 'tab-other' }
export const other = { browserId: 'browser-other', sessionId: 'tab-x' }

export const scanJobs = reactive({ jobs: [] as ScanJob[], cancel: vi.fn(async () => undefined) })

export const channel = (() => {
  const listeners = new Set<(event: unknown) => void>()
  return {
    send: vi.fn(),
    onEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: vi.fn(),
    hear: (event: unknown) => listeners.forEach((listener) => listener(event)),
  }
})()

export const rootFolders = reactive({
  folders: [
    { id: 7, name: 'Audiobooks A', path: '/media/audiobooks' },
    { id: 9, name: 'Audiobooks B', path: '/media/b' },
  ],
})

export const libraryImport = reactive({ resultsSeen: false, rootFolderId: null as number | null })

// Every test starts from the same mocks: no scans, no calls. The channel's listeners stay: they are the
// tab-long ones (hidden keys, menu read state) the app registers once
export function resetJobsStoreMocks() {
  scanJobs.jobs = []
  scanJobs.cancel.mockClear()
  channel.send.mockClear()
  libraryImport.resultsSeen = false
  libraryImport.rootFolderId = null
}

export function scan(overrides: Partial<ScanJob> = {}): ScanJob {
  return {
    jobExternalId: 'a',
    rootFolderId: 7,
    rootFolderPath: '/media/audiobooks',
    status: 'running',
    startedAt: '2026-08-08T10:40:00Z',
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
    origin: own,
    joinedBy: [],
    acknowledgedBy: null,
    lastChangeBy: null,
    eventId: '1-1',
    lastChangeOwn: false,
    canceling: false,
    ...overrides,
  }
}

export const done = (overrides: Partial<ScanJob> = {}) =>
  scan({ status: 'done', itemCount: 2, finishedAt: '2026-08-08T10:42:00Z', ...overrides })
