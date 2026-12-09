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
import { mount, flushPromises, RouterLinkStub, type VueWrapper } from '@vue/test-utils'

type ActivityItem = {
  id: string
  title?: string
  status?: string
  downloadClientId?: string
  downloadClient?: string
  downloadClientType?: string
  progress?: number
  canRemove?: boolean
}

type ActivityViewVm = {
  allActivityItems: ActivityItem[]
  filteredQueue: ActivityItem[]
  filterText: string
  showRemoveModal: boolean
  clientHasQueueEntry: boolean | null
  queueHealthClients: Array<{ name: string; isUnavailable?: boolean }>
  removeFromQueue: (item: ActivityItem) => Promise<void> | void
  confirmRemove: () => Promise<void>
}

const mockSignalR = () => {
  vi.doMock('@/services/signalr', () => ({
    signalRService: {
      onQueueUpdate: vi.fn(() => () => undefined),
    },
  }))
}

const mockApi = (overrides: Record<string, unknown> = {}) => {
  const apiService = {
    getQueue: vi.fn(async () => []),
    removeFromQueue: vi.fn(async () => undefined),
    cancelDownload: vi.fn(async () => undefined),
    ...overrides,
  }

  vi.doMock('@/services/api', () => ({
    apiService,
  }))

  return apiService
}

const mockConfigurationStore = (showCompletedExternalDownloads = false) => {
  vi.doMock('@/stores/configuration', () => ({
    useConfigurationStore: () => ({
      applicationSettings: { showCompletedExternalDownloads },
      loadApplicationSettings: vi.fn(async () => undefined),
    }),
  }))
}

const mockLibraryStore = (audiobooks: Array<{ id: number; title: string }> = []) => {
  vi.doMock('@/stores/library', () => ({
    useLibraryStore: () => ({
      audiobooks,
    }),
  }))
}

let currentMoveJobsStore: Record<string, unknown>

const mockMoveJobsStore = (overrides: Record<string, unknown> = {}) => {
  currentMoveJobsStore = {
    trackedJobs: [],
    start: vi.fn(),
    ...overrides,
  }

  return currentMoveJobsStore
}

const mockDownloadsStore = (overrides: Record<string, unknown> = {}) => {
  const store = {
    activeDownloads: [],
    completedDownloads: [],
    failedDownloads: [],
    loadDownloads: vi.fn(async () => undefined),
    ...overrides,
  }

  vi.doMock('@/stores/downloads', () => ({
    useDownloadsStore: () => store,
  }))

  return store
}

const mountActivityView = async () => {
  const { default: ActivityViewComponent } = await import('@/views/activity/ActivityView.vue')
  const wrapper = mount(ActivityViewComponent, {
    global: {
      stubs: {
        CustomSelect: true,
        RouterLink: { template: '<a><slot /></a>' },
      },
    },
  })

  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 0))
  return wrapper
}

describe('ActivityView', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    mockMoveJobsStore()
    vi.doMock('@/stores/moveJobs', () => ({
      useMoveJobsStore: () => currentMoveJobsStore,
    }))
    vi.spyOn(globalThis, 'setInterval').mockReturnValue(
      1 as unknown as ReturnType<typeof setInterval>,
    )
    vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('leaves library moves to the Jobs page', async () => {
    mockSignalR()
    mockApi()
    mockConfigurationStore(false)
    mockLibraryStore([{ id: 42, title: 'Book' }])
    mockDownloadsStore()
    mockMoveJobsStore({
      trackedJobs: [
        {
          jobId: 'job-1',
          audiobookId: 42,
          status: 'Running',
          progress: 37.5,
          phase: 'Copying',
          target: '/library/book',
        },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.allActivityItems.some((item) => item.id === 'move:job-1')).toBe(false)
    expect(wrapper.text()).not.toContain('38%')
    expect(wrapper.text()).not.toContain('Moving')
  })

  it('includes completed external downloads from the downloads store in the unified list', async () => {
    mockSignalR()
    mockApi()
    mockConfigurationStore(false)
    mockLibraryStore()
    mockDownloadsStore({
      completedDownloads: [
        {
          id: 'd1',
          status: 'Completed',
          progress: 100,
          downloadClientId: 'SABnzbd',
          startedAt: new Date().toISOString(),
          title: 'One',
          downloadedSize: 1000,
          totalSize: 1000,
        },
        {
          id: 'd2',
          status: 'Completed',
          progress: 100,
          downloadClientId: 'qbittorrent',
          startedAt: new Date().toISOString(),
          title: 'Two',
          downloadedSize: 2000,
          totalSize: 2000,
        },
        {
          id: 'd3',
          status: 'Completed',
          progress: 100,
          downloadClientId: 'transmission',
          startedAt: new Date().toISOString(),
          title: 'Three',
          downloadedSize: 3000,
          totalSize: 3000,
        },
        {
          id: 'd4',
          status: 'Completed',
          progress: 100,
          downloadClientId: 'nzbget',
          startedAt: new Date().toISOString(),
          title: 'Four',
          downloadedSize: 4000,
          totalSize: 4000,
        },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.allActivityItems.map((item) => item.id)).toEqual(
      expect.arrayContaining(['d1', 'd2', 'd3', 'd4']),
    )
    expect(vm.filteredQueue).toHaveLength(4)
  })

  it('filters the unified activity list by text', async () => {
    mockSignalR()
    mockApi()
    mockConfigurationStore(true)
    mockLibraryStore()
    mockDownloadsStore({
      completedDownloads: [
        {
          id: 'd1',
          status: 'Completed',
          progress: 100,
          downloadClientId: 'SABnzbd',
          startedAt: new Date().toISOString(),
          title: 'One',
          downloadedSize: 1000,
          totalSize: 1000,
        },
        {
          id: 'd2',
          status: 'Completed',
          progress: 100,
          downloadClientId: 'qbittorrent',
          startedAt: new Date().toISOString(),
          title: 'Two',
          downloadedSize: 2000,
          totalSize: 2000,
        },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    vm.filterText = 'two'
    await flushPromises()

    expect(vm.filteredQueue).toHaveLength(1)
    expect(vm.filteredQueue[0]?.id).toBe('d2')
  })

  it('removes a queue-backed item from the client', async () => {
    const queueItem = {
      id: 'q1',
      title: 'Queue Item',
      status: 'downloading',
      progress: 50,
      size: 1000,
      downloaded: 500,
      downloadClientId: 'qbittorrent',
      downloadClient: 'qbittorrent',
      canRemove: true,
    }

    mockSignalR()
    const apiService = mockApi({
      getQueue: vi.fn(async () => [queueItem]),
    })
    mockConfigurationStore(false)
    mockLibraryStore()
    mockDownloadsStore()

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm
    const item = vm.allActivityItems.find((entry) => entry.id === 'q1')

    expect(item).toBeDefined()

    await vm.removeFromQueue(item!)
    expect(vm.showRemoveModal).toBe(true)
    expect(vm.clientHasQueueEntry).toBe(true)

    await vm.confirmRemove()
    expect(apiService.removeFromQueue).toHaveBeenCalledWith('q1', 'qbittorrent')
  })

  it('offers Listenarr-only removal when an external item is no longer in the client queue', async () => {
    mockSignalR()
    const apiService = mockApi({
      getQueue: vi.fn(async () => []),
    })
    mockConfigurationStore(false)
    mockLibraryStore()
    const downloadsStore = mockDownloadsStore({
      completedDownloads: [
        {
          id: 'ext-1',
          status: 'Completed',
          progress: 100,
          downloadClientId: 'SABnzbd',
          startedAt: new Date().toISOString(),
          title: 'Completed External',
          downloadedSize: 100,
          totalSize: 100,
        },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm
    const item = vm.allActivityItems.find((entry) => entry.id === 'ext-1')

    expect(item).toBeDefined()

    await vm.removeFromQueue(item!)
    expect(vm.showRemoveModal).toBe(true)
    expect(vm.clientHasQueueEntry).toBe(false)

    await vm.confirmRemove()
    expect(apiService.cancelDownload).toHaveBeenCalledWith('ext-1')
    expect(downloadsStore.loadDownloads).toHaveBeenCalled()
  })

  it('deduplicates failed queue items against failed download records', async () => {
    const queueFailed = {
      id: 'q1',
      title: 'Queue Failed',
      status: 'failed',
      progress: 0,
      size: 0,
      downloaded: 0,
      downloadClientId: 'qbittorrent',
      downloadClient: 'qbittorrent',
    }

    mockSignalR()
    mockApi({
      getQueue: vi.fn(async () => [queueFailed]),
    })
    mockConfigurationStore(false)
    mockLibraryStore()
    mockDownloadsStore({
      failedDownloads: [
        {
          id: 'q1',
          status: 'Failed',
          progress: 0,
          downloadClientId: 'qbittorrent',
          title: 'Queue Failed (DB copy)',
        },
        { id: 'd1', status: 'Failed', progress: 0, downloadClientId: 'DDL', title: 'DDL Failed' },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm

    expect(vm.allActivityItems).toHaveLength(2)
    expect(vm.allActivityItems.filter((item) => item.id === 'q1')).toHaveLength(1)
    expect(vm.allActivityItems.some((item) => item.id === 'd1')).toBe(true)
  })

  it('removes a failed DDL download through Listenarr cancellation', async () => {
    mockSignalR()
    const apiService = mockApi()
    mockConfigurationStore(false)
    mockLibraryStore()
    const downloadsStore = mockDownloadsStore({
      failedDownloads: [
        { id: 'd1', status: 'Failed', progress: 0, downloadClientId: 'DDL', title: 'DDL Failed' },
      ],
    })

    const wrapper = await mountActivityView()
    const vm = wrapper.vm as unknown as ActivityViewVm
    const item = vm.allActivityItems.find((entry) => entry.id === 'd1')

    expect(item).toBeDefined()

    await vm.removeFromQueue(item!)
    expect(vm.clientHasQueueEntry).toBe(true)

    await vm.confirmRemove()
    expect(apiService.cancelDownload).toHaveBeenCalledWith('d1')
    expect(downloadsStore.loadDownloads).toHaveBeenCalled()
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

// What the Activity page shows and does, pinned before it moves to the shared list-page
// components: its columns and cells, filter, empty and loading states, virtual scrolling on
// desktop, and the remove flow.

type Item = Record<string, unknown>

const api = {
  getQueue: vi.fn(),
  removeFromQueue: vi.fn(),
  cancelDownload: vi.fn(),
}
const downloads = {
  activeDownloads: [] as Item[],
  completedDownloads: [] as Item[],
  failedDownloads: [] as Item[],
  loadDownloads: vi.fn(async () => undefined),
}

function queueItem(n: number, overrides: Item = {}): Item {
  return {
    id: `q-${n}`,
    title: `Item ${n}`,
    status: 'downloading',
    progress: 42,
    size: 4096,
    downloaded: 2048,
    downloadSpeed: 0,
    quality: 'MP3',
    language: 'English',
    downloadClientId: 'qbit',
    downloadClient: 'qBittorrent',
    downloadClientType: 'external',
    canRemove: true,
    ...overrides,
  }
}

let wrapper: VueWrapper | undefined
// The last queue update handler the page registered with SignalR
let queueUpdate: ((queue: Item[]) => void) | undefined

async function mountActivity({ queue = [] as Item[], mobile = false } = {}) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation(() => ({
      matches: mobile,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
  api.getQueue.mockResolvedValue(queue)
  vi.doMock('@/services/signalr', () => ({
    signalRService: {
      onQueueUpdate: vi.fn((handler: (queue: Item[]) => void) => {
        queueUpdate = handler
        return () => undefined
      }),
    },
  }))
  vi.doMock('@/services/api', () => ({ apiService: api }))
  vi.doMock('@/stores/configuration', () => ({
    useConfigurationStore: () => ({
      applicationSettings: { showCompletedExternalDownloads: false },
      loadApplicationSettings: vi.fn(async () => undefined),
    }),
  }))
  vi.doMock('@/stores/library', () => ({
    useLibraryStore: () => ({ audiobooks: [{ id: 7, title: 'Dune (library title)' }] }),
  }))
  vi.doMock('@/stores/downloads', () => ({ useDownloadsStore: () => downloads }))
  vi.doMock('@/services/errorTracking', () => ({ errorTracking: { captureException: vi.fn() } }))
  vi.doMock('@/services/toastService', () => ({ useToast: () => ({ error: vi.fn() }) }))

  const { default: ActivityView } = await import('@/views/activity/ActivityView.vue')
  wrapper = mount(ActivityView, {
    attachTo: document.body,
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  await flushPromises()
  return wrapper
}

const rows = (w: VueWrapper) => w.findAll('.queue-row')
// The remove modal, wherever it is rendered: its own markup, or the shared modal (inline in tests)
const modal = () => document.body.querySelector<HTMLElement>('[role="dialog"], .modal-content')
function modalButton(label: string): HTMLButtonElement {
  const button = [...(modal()?.querySelectorAll('button') ?? [])].find(
    (candidate) => candidate.textContent?.trim() === label,
  )
  if (!button) throw new Error(`No "${label}" button in the modal`)
  return button as HTMLButtonElement
}

describe('ActivityView on the shared list-page components', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(globalThis, 'setInterval').mockReturnValue(
      1 as unknown as ReturnType<typeof setInterval>,
    )
    vi.spyOn(globalThis, 'clearInterval').mockImplementation(() => undefined)
    downloads.activeDownloads = []
    downloads.completedDownloads = []
    downloads.failedDownloads = []
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  // A row is only re-rendered when its memo keys change: those must hold all it shows
  it('updates a row whose snapshot turns stale, or that can no longer be removed, alone', async () => {
    const w = await mountActivity({ queue: [queueItem(1)] })
    expect(rows(w)[0]!.find('.stale-badge').exists()).toBe(false)
    expect(rows(w)[0]!.find('[title="Remove from Queue"]').exists()).toBe(true)

    queueUpdate!([
      queueItem(1, {
        isStaleSnapshot: true,
        snapshotAgeSeconds: 120,
        snapshotFailureReason: 'timeout',
        canRemove: false,
      }),
    ])
    await flushPromises()

    expect(rows(w)[0]!.find('.stale-badge').exists()).toBe(true)
    expect(rows(w)[0]!.find('[title="Remove from Queue"]').exists()).toBe(false)
  })

  it('lists the downloads under its columns, with each cell', async () => {
    const w = await mountActivity({
      queue: [
        queueItem(1, { audiobookId: 7, eta: 150 }),
        queueItem(2, {
          quality: '*',
          language: undefined,
          status: 'importblocked',
          isStaleSnapshot: true,
          snapshotAgeSeconds: 120,
          snapshotFailureReason: 'timeout',
        }),
      ],
    })

    expect(w.find('h1').text()).toContain('Activity')
    expect(w.findAll('.queue-header > div').map((cell) => cell.text())).toEqual([
      'Title',
      'Quality',
      'Language',
      'Progress',
      'ETA',
      'Status',
      '',
    ])
    const [first, second] = rows(w)
    // The library's title, linked to the book
    const link = first!.findComponent(RouterLinkStub)
    expect(link.props('to')).toBe('/audiobooks/7')
    expect(link.text()).toBe('Dune (library title)')
    expect(first!.find('.col-quality .quality-tag').text()).toBe('MP3')
    expect(first!.find('.col-language').text()).toBe('English')
    expect(first!.find('.col-progress .progress-cell').exists()).toBe(true)
    expect(first!.find('.col-eta').text()).toBe('2m')
    expect(first!.find('.status-badge').text()).toBe('Downloading')
    expect(first!.find('.status-badge').classes()).toContain('downloading')
    expect(first!.find('.stale-badge').exists()).toBe(false)

    expect(second!.find('.col-title').text()).toBe('Item 2')
    expect(second!.find('.col-quality').text()).toBe('-')
    expect(second!.find('.col-language').text()).toBe('-')
    expect(second!.find('.col-eta').text()).toBe('-')
    expect(second!.find('.status-badge').text()).toBe('Import Blocked')
    expect(second!.find('.stale-badge').text()).toBe('Cached')
    expect(second!.find('.stale-badge').attributes('title')).toBe(
      'Showing cached queue data for qBittorrent captured 2m old after a timeout',
    )
    expect(w.find('.queue-health-banner').text()).toContain('Using cached queue data')
  })

  it('filters the downloads, and clears the filter', async () => {
    const w = await mountActivity({
      queue: [queueItem(1, { title: 'Dune' }), queueItem(2, { title: 'Emma' })],
    })
    const input = w.get('.filter-input')
    expect(input.attributes('placeholder')).toBe('Filter activity...')

    await input.setValue('emma')
    expect(rows(w).map((row) => row.find('.col-title').text())).toEqual(['Emma'])

    await input.setValue('nothing like it')
    expect(rows(w)).toHaveLength(0)
    expect(w.text()).toContain('No Matching Downloads')
    expect(w.text()).toContain('No downloads match your filter.')

    await w.get('.filter-clear').trigger('click')
    expect(rows(w)).toHaveLength(2)
  })

  it('says when there are no downloads', async () => {
    const w = await mountActivity()

    expect(w.find('.queue-grid-container').exists()).toBe(false)
    expect(w.text()).toContain('No Active Downloads')
  })

  it('says it is loading while the first queue is on its way', async () => {
    let resolveQueue!: (queue: Item[]) => void
    api.getQueue.mockImplementation(() => new Promise((resolve) => (resolveQueue = resolve)))
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation(() => ({ matches: false })),
    )
    vi.doMock('@/services/signalr', () => ({
      signalRService: { onQueueUpdate: vi.fn(() => () => undefined) },
    }))
    vi.doMock('@/services/api', () => ({ apiService: api }))
    vi.doMock('@/stores/configuration', () => ({
      useConfigurationStore: () => ({
        applicationSettings: {},
        loadApplicationSettings: vi.fn(async () => undefined),
      }),
    }))
    vi.doMock('@/stores/library', () => ({ useLibraryStore: () => ({ audiobooks: [] }) }))
    vi.doMock('@/stores/downloads', () => ({ useDownloadsStore: () => downloads }))
    const { default: ActivityView } = await import('@/views/activity/ActivityView.vue')
    wrapper = mount(ActivityView, { global: { stubs: { RouterLink: RouterLinkStub } } })
    await flushPromises()

    expect(wrapper.text()).toContain('Loading queue...')

    resolveQueue([queueItem(1)])
    await flushPromises()
    expect(wrapper.text()).not.toContain('Loading queue...')
    expect(rows(wrapper)).toHaveLength(1)
  })

  it('renders only the rows in view on desktop, and follows the scroll', async () => {
    const w = await mountActivity({
      queue: Array.from({ length: 100 }, (_, index) => queueItem(index + 1)),
    })
    const container = w.get('.queue-grid-container')
    expect(container.classes()).not.toContain('is-static')
    // 37 px rows: the whole list's height, for the scrollbar
    expect(w.get('.queue-body-spacer').attributes('style')).toContain('height: 3700px')

    Object.defineProperty(container.element, 'clientHeight', { value: 370, configurable: true })
    container.element.scrollTop = 37 * 50
    await container.trigger('scroll')

    // 10 rows in view, and 5 more on each side
    expect(rows(w)).toHaveLength(20)
    expect(rows(w)[0]!.find('.col-title').text()).toBe('Item 46')
    expect(w.get('.queue-body').attributes('style')).toContain('translateY(1665px)')
  })

  describe('remove', () => {
    it('asks first, with the download and what removing does', async () => {
      const w = await mountActivity({ queue: [queueItem(1)] })

      await rows(w)[0]!.get('button[title="Remove from Queue"]').trigger('click')

      const text = modal()!.textContent!
      expect(text).toContain('Remove from Queue')
      expect(text).toContain('Are you sure you want to remove this download?')
      expect(text).toContain('Item 1')
      expect(text).toContain('qBittorrent')
      expect(text).toContain('42.0% complete')
      expect(text).toContain('This will remove the download from your download client.')
    })

    it('does nothing when canceled', async () => {
      const w = await mountActivity({ queue: [queueItem(1)] })
      await rows(w)[0]!.get('button[title="Remove from Queue"]').trigger('click')

      modalButton('Cancel').click()
      await flushPromises()

      expect(modal()).toBeNull()
      expect(api.removeFromQueue).not.toHaveBeenCalled()
      expect(api.cancelDownload).not.toHaveBeenCalled()
    })

    it('removes it from its client, says so while it works, then closes', async () => {
      const w = await mountActivity({ queue: [queueItem(1)] })
      await rows(w)[0]!.get('button[title="Remove from Queue"]').trigger('click')
      let finish!: () => void
      api.removeFromQueue.mockImplementation(() => new Promise<void>((r) => (finish = r)))

      modalButton('Remove').click()
      await flushPromises()
      expect(modalButton('Removing...').disabled).toBe(true)

      finish()
      await flushPromises()
      expect(api.removeFromQueue).toHaveBeenCalledWith('q-1', 'qbit')
      expect(modal()).toBeNull()
    })

    it('offers to remove the Listenarr record only when its client no longer has it', async () => {
      downloads.activeDownloads = [
        {
          id: 'd-1',
          title: 'Lost download',
          status: 'Downloading',
          progress: 10,
          totalSize: 100,
          downloadedSize: 10,
          downloadClientId: 'sab',
        },
      ]
      api.cancelDownload.mockResolvedValue(true)
      const w = await mountActivity()
      await rows(w)[0]!.get('button[title="Remove from Queue"]').trigger('click')

      const text = modal()!.textContent!
      expect(text).toContain("This download was not found in the selected download client's queue.")
      expect(text).toContain('Removing it here will only delete the Listenarr record')

      modalButton('Remove from Listenarr').click()
      await flushPromises()
      expect(api.cancelDownload).toHaveBeenCalledWith('d-1')
      expect(api.removeFromQueue).not.toHaveBeenCalled()
    })

    it('cancels a direct download', async () => {
      const w = await mountActivity({
        queue: [queueItem(1, { downloadClientId: 'DDL', downloadClientType: 'DDL' })],
      })
      api.cancelDownload.mockResolvedValue(true)
      await rows(w)[0]!.get('button[title="Remove from Queue"]').trigger('click')
      expect(modal()!.textContent).toContain('Are you sure you want to remove this download?')

      modalButton('Remove').click()
      await flushPromises()

      expect(api.cancelDownload).toHaveBeenCalledWith('q-1')
    })
  })
})
