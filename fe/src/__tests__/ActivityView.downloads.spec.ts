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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  mockApi,
  mockConfigurationStore,
  mockDownloadsStore,
  mockLibraryStore,
  mockMoveJobsStore,
  mockSignalR,
  mountActivityView,
  moveJobsStoreGiven,
  type ActivityViewVm,
} from './support/activityViewMocks'

describe('ActivityView', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mockMoveJobsStore()
    vi.doMock('@/stores/moveJobs', () => ({
      useMoveJobsStore: () => moveJobsStoreGiven(),
    }))
    vi.spyOn(globalThis, 'setInterval').mockReturnValue(
      1 as unknown as ReturnType<typeof setInterval>,
    )
    vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('maps ImportPending and ImportBlocked downloads to activity rows', async () => {
    mockSignalR()
    mockApi()
    mockConfigurationStore(false)
    mockLibraryStore()
    mockDownloadsStore({
      activeDownloads: [
        {
          id: 'd-importpending',
          title: 'Import Pending',
          status: 'ImportPending',
          progress: 99,
          totalSize: 1000,
          downloadedSize: 990,
          downloadClientId: 'qbittorrent',
          startedAt: new Date().toISOString(),
        },
      ],
      failedDownloads: [
        {
          id: 'd-importblocked',
          title: 'Import Blocked',
          status: 'ImportBlocked',
          progress: 100,
          totalSize: 1000,
          downloadedSize: 1000,
          downloadClientId: 'qbittorrent',
          startedAt: new Date().toISOString(),
        },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.allActivityItems.find((item) => item.id === 'd-importpending')?.status).toBe(
      'importpending',
    )
    expect(vm.allActivityItems.find((item) => item.id === 'd-importblocked')?.status).toBe(
      'importblocked',
    )
  })

  it('shows unavailable client health even when no queue items are returned', async () => {
    mockSignalR()
    mockApi({
      getQueue: vi.fn(async () => ({
        items: [],
        clients: [
          {
            clientId: 'qb-1',
            clientName: 'qBittorrent',
            clientType: 'qbittorrent',
            snapshotState: 'unavailable',
            isStaleSnapshot: false,
            isUnavailable: true,
            snapshotFailureReason: 'timeout',
            itemCount: 0,
          },
        ],
        generatedAt: new Date().toISOString(),
        hasStaleData: false,
        hasUnavailableClients: true,
      })),
    })
    mockConfigurationStore(false)
    mockLibraryStore()
    mockDownloadsStore()

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.queueHealthClients).toHaveLength(1)
    expect(vm.queueHealthClients[0]?.name).toBe('qBittorrent')
    expect(wrapper.text()).toContain('Some queue data is unavailable')
    expect(wrapper.text()).toContain('qBittorrent unavailable after a timeout')
  })

  it('hides downloads-store rows for an unavailable client and keeps other rows visible', async () => {
    mockSignalR()
    mockApi({
      getQueue: vi.fn(async () => ({
        items: [],
        clients: [
          {
            clientId: 'QB-1',
            clientName: 'qBittorrent',
            clientType: 'qbittorrent',
            snapshotState: 'unavailable',
            isStaleSnapshot: false,
            isUnavailable: true,
            snapshotFailureReason: 'error',
            itemCount: 0,
          },
        ],
        generatedAt: new Date().toISOString(),
        hasStaleData: false,
        hasUnavailableClients: true,
      })),
    })
    mockConfigurationStore(true)
    mockLibraryStore()
    const startedAt = new Date().toISOString()
    const download = (id: string, downloadClientId: string, status: string) => ({
      id,
      status,
      progress: status === 'Completed' ? 100 : 40,
      downloadClientId,
      startedAt,
      title: id,
      downloadedSize: 400,
      totalSize: 1000,
    })
    mockDownloadsStore({
      activeDownloads: [
        download('down-active', 'qb-1', 'Downloading'),
        download('ddl-active', 'DDL', 'Downloading'),
      ],
      completedDownloads: [
        download('down-completed', 'qb-1', 'Completed'),
        download('live-completed', 'qb-2', 'Completed'),
      ],
      failedDownloads: [download('down-failed', 'Qb-1', 'Failed')],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.allActivityItems.map((item) => item.id).sort()).toEqual([
      'ddl-active',
      'live-completed',
    ])
    expect(wrapper.text()).toContain('qBittorrent unavailable after a client error')
  })

  it('prefers the queue snapshot over a DDL active download with the same tracked id', async () => {
    mockSignalR()
    mockApi({
      getQueue: vi.fn(async () => ({
        items: [
          {
            id: 'ddl-alice',
            title: 'Alice in Wonderland',
            status: 'downloading',
            progress: 42,
            size: 1000,
            downloaded: 420,
            downloadSpeed: 0,
            quality: 'M4B',
            downloadClient: 'Direct Download',
            downloadClientId: 'DDL',
            downloadClientType: 'ddl',
            addedAt: new Date().toISOString(),
            canPause: false,
            canRemove: true,
          },
        ],
        clients: [],
        generatedAt: new Date().toISOString(),
        hasStaleData: false,
        hasUnavailableClients: false,
      })),
    })
    mockConfigurationStore(false)
    mockLibraryStore()
    mockDownloadsStore({
      activeDownloads: [
        {
          id: 'ddl-alice',
          title: 'Alice in Wonderland',
          status: 'Queued',
          progress: 0,
          totalSize: 1000,
          downloadedSize: 0,
          downloadClientId: 'DDL',
          startedAt: new Date().toISOString(),
        },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.allActivityItems).toHaveLength(1)
    expect(vm.allActivityItems[0]?.id).toBe('ddl-alice')
    expect(vm.allActivityItems[0]?.status).toBe('downloading')
    expect(vm.allActivityItems[0]?.progress).toBe(42)
    expect(vm.allActivityItems[0]?.downloadClientType).toBe('ddl')
  })

  it('prefers the queue snapshot over an external active download with the same tracked id', async () => {
    mockSignalR()
    mockApi({
      getQueue: vi.fn(async () => ({
        items: [
          {
            id: 'tracked-artemis',
            title: 'Artemis',
            status: 'completed',
            progress: 100,
            size: 489100000,
            downloaded: 489100000,
            downloadSpeed: 77300,
            quality: 'Unknown',
            downloadClient: 'QBIT',
            downloadClientId: 'qb-1',
            downloadClientType: 'qbittorrent',
            addedAt: new Date().toISOString(),
            canPause: false,
            canRemove: true,
          },
        ],
        clients: [],
        generatedAt: new Date().toISOString(),
        hasStaleData: false,
        hasUnavailableClients: false,
      })),
    })
    mockConfigurationStore(true)
    mockLibraryStore()
    mockDownloadsStore({
      activeDownloads: [
        {
          id: 'tracked-artemis',
          title: 'Artemis',
          status: 'Downloading',
          progress: 100,
          totalSize: 489100000,
          downloadedSize: 489100000,
          downloadClientId: 'qb-1',
          startedAt: new Date().toISOString(),
        },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.allActivityItems).toHaveLength(1)
    expect(vm.allActivityItems[0]?.id).toBe('tracked-artemis')
    expect(vm.allActivityItems[0]?.status).toBe('completed')
    expect(vm.allActivityItems[0]?.title).toBe('Artemis')
  })
})
