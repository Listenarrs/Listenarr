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
import { computed, reactive } from 'vue'

// The specs reset modules before each test, which would give the factories a copy of this module of their
// own: the state the specs and the factories share is kept apart from the module, one per run
function once<T>(key: string, create: () => T): T {
  const shared = globalThis as unknown as Record<string, unknown>
  const id = 'appActivityBadge.' + key
  return (shared[id] ??= create()) as T
}

// What the specs of the App's activity badge replace its stores and services with. The module factories are
// what the specs' vi.mock calls return: they are here, with the state they share, so each spec only lists
// which modules it replaces

export const deleteOperationsMock = once('deleteOperationsMock', () => ({
  operations: [] as Array<{
    id: string
    kind: 'single' | 'bulk'
    title: string
    audiobookId?: number
    status: 'deleting' | 'completed' | 'failed'
    progress: number
    total: number
    processed: number
    deleted: number
    failed: number
    currentTitle?: string
    startedAt: string
    error?: string
    dismissed?: boolean
  }>,
  dismiss: vi.fn(),
  clearFinished: vi.fn(),
}))

export const scanSignalRMock = once('scanSignalRMock', () => ({
  callback: null as
    | ((job: {
        jobId: string
        audiobookId?: number | null
        status: string
        found?: number
        created?: number
        error?: string
      }) => void)
    | null,
}))

export const notificationSignalRMock = once('notificationSignalRMock', () => ({
  callback: null as
    | ((notification: { id: string; title: string; message: string; timestamp: string }) => void)
    | null,
}))

export const scanJobStatusMock = once('scanJobStatusMock', () =>
  vi.fn(async (jobId: string) => ({
    id: jobId,
    audiobookId: 42,
    status: 'Queued',
    enqueuedAt: '2026-08-08T12:00:00Z',
    canRequeue: true,
  })),
)

export const moveJobsMock = once('moveJobsMock', () => ({
  trackedJobs: [] as Array<{
    jobId: string
    audiobookId?: number
    status: string
    progress: number
    phase?: string
    target?: string
  }>,
  start: vi.fn(),
  stop: vi.fn(),
  loadActiveJobs: vi.fn(async () => undefined),
}))

// The scans of this tab, as the cog and the Jobs page list them: the scan model the job event service
// feeds, kept reactive so the cog follows it as it changes
export const scanJobsMock = once('scanJobsMock', () => ({
  store: null as null | {
    jobs: Array<Record<string, unknown>>
    startSyncing: ReturnType<typeof vi.fn>
    cancel: ReturnType<typeof vi.fn>
  },
}))

export const libraryImportModule = () => ({ useLibraryImportStore: () => ({}) })

export const scanJobsModule = () => {
  const store = reactive({
    jobs: [] as Array<Record<string, unknown>>,
    startSyncing: vi.fn(),
    cancel: vi.fn(async () => undefined),
  })
  scanJobsMock.store = store
  return { useScanJobsStore: () => store }
}

export const rootFoldersModule = () => ({
  useRootFoldersStore: () =>
    reactive({ folders: [{ id: 7, name: 'Audiobooks A', path: '/media/audiobooks' }] }),
})

export const identityModule = () => ({
  getBrowserId: () => 'browser-own',
  getSessionId: () => 'tab-own',
})

export const moveJobsModule = () => ({ useMoveJobsStore: () => moveJobsMock })

export const deleteOperationsModule = () => ({
  useLibraryDeleteOperationsStore: () => deleteOperationsMock,
})

// The downloads store, so App.vue picks up the activeDownloads correctly
export const downloadsModule = () => ({
  useDownloadsStore: () => ({
    // activeDownloads is a computed-like value in the real store
    activeDownloads: computed(() => []),
    loadDownloads: vi.fn(async () => undefined),
  }),
})

// Auth, so the component proceeds through its authenticated path
export const authModule = () => ({
  useAuthStore: () => ({
    user: { authenticated: true },
    loadCurrentUser: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
  }),
})

// A minimal signalR service (no-op event registrations)
export const signalrModule = () => ({
  signalRService: {
    connect: vi.fn(async () => undefined),
    onConnected: vi.fn(() => () => undefined),
    onQueueUpdate: vi.fn(() => () => undefined),
    onFilesRemoved: vi.fn(() => () => undefined),
    onScanJobUpdate: vi.fn((callback) => {
      scanSignalRMock.callback = callback
      return () => {
        if (scanSignalRMock.callback === callback) scanSignalRMock.callback = null
      }
    }),
    onToast: vi.fn(() => () => undefined),
    onDownloadUpdate: vi.fn(() => () => undefined),
    onDownloadsList: vi.fn(() => () => undefined),
    onNotification: vi.fn((callback) => {
      notificationSignalRMock.callback = callback
      return () => undefined
    }),
  },
})

// The API calls used during mount: only what the specs need
export const apiModule = () => ({
  apiService: {
    getQueue: vi.fn(async () => []),
    getServiceHealth: vi.fn(async () => ({ version: '0.0.0' })),
    getBootstrapConfig: vi.fn(async () => ({ authenticationRequired: false })),
    getStartupConfig: vi.fn(async () => ({ authenticationRequired: false })),
    getLibrary: vi.fn(async () => []),
    getScanJobStatus: scanJobStatusMock,
  },
})

export const routerModule = () => ({ preloadRoute: vi.fn() })
