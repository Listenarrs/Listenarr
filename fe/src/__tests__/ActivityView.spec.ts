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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'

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
    signalRService: { onQueueUpdate: vi.fn(() => () => undefined) },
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

describe('ActivityView', () => {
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
