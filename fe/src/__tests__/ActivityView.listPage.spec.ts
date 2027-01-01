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

// queue: a promise holds the first answer back
async function mountActivity({ queue = [] as Item[] | Promise<Item[]>, mobile = false } = {}) {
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
  vi.doMock('@/stores/moveJobs', () => ({
    useMoveJobsStore: () => ({ trackedJobs: [], start: vi.fn() }),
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

  // The Cached badge's tooltip reads the snapshot's age and failure: a row of the same status and
  // progress must still re-render when they change
  it('updates the Cached tooltip of a stale row when the snapshot ages or its failure changes', async () => {
    const stale = (snapshotAgeSeconds: number, snapshotFailureReason: string) =>
      queueItem(1, { isStaleSnapshot: true, snapshotAgeSeconds, snapshotFailureReason })
    const w = await mountActivity({ queue: [stale(120, 'timeout')] })
    const tooltip = () => rows(w)[0]!.find('.stale-badge').attributes('title')
    expect(tooltip()).toContain('captured 2m old after a timeout')

    queueUpdate!([stale(180, 'timeout')])
    await flushPromises()
    expect(tooltip()).toContain('captured 3m old')

    queueUpdate!([stale(180, 'canceled')])
    await flushPromises()
    expect(tooltip()).toContain('after a canceled request')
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
    const w = await mountActivity({
      queue: new Promise<Item[]>((resolve) => (resolveQueue = resolve)),
    })

    expect(w.text()).toContain('Loading queue...')

    resolveQueue([queueItem(1)])
    await flushPromises()
    expect(w.text()).not.toContain('Loading queue...')
    expect(rows(w)).toHaveLength(1)
  })

  // Rendering only the rows in view, and following the scroll, is DataGrid's (its own tests): here,
  // that Activity asks for it, with rows of its own height
  it('gives its rows a fixed height, to render only those in view on desktop', async () => {
    const w = await mountActivity({
      queue: Array.from({ length: 100 }, (_, index) => queueItem(index + 1)),
    })

    expect(w.get('.queue-grid-container').classes()).not.toContain('is-static')
    expect(w.get('.queue-body-spacer').attributes('style')).toContain('height: 3700px')
    expect(rows(w).length).toBeLessThan(100)
  })

  describe('remove', () => {
    // The dialog's wording is RemoveFromQueueModal's (its own tests): here, that it opens on the
    // row's download
    it('asks first, about the download of its row', async () => {
      const w = await mountActivity({ queue: [queueItem(1)] })

      await rows(w)[0]!.get('button[title="Remove from Queue"]').trigger('click')

      const text = modal()!.textContent!
      expect(text).toContain('Item 1')
      expect(text).toContain('qBittorrent')
      expect(text).toContain('42.0% complete')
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

      modalButton('Remove').click()
      await flushPromises()

      expect(api.cancelDownload).toHaveBeenCalledWith('q-1')
    })
  })
})
