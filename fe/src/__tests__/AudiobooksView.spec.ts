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
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import AudiobooksView from '@/views/library/AudiobooksView.vue'
import { useLibraryStore } from '@/stores/library'
// apiService stubbed in vi.mock below if needed

const { mockGetAudiobookDeleteCapabilities, mockGetAuthorLookup } = vi.hoisted(() => ({
  mockGetAudiobookDeleteCapabilities: vi.fn(async () => ({
    canRemoveFromLibrary: true,
    canDeleteTrackedFiles: true,
    canDeleteFolder: true,
    reason: null,
    fallbackAction: 'RemoveFromLibraryOnly' as const,
  })),
  mockGetAuthorLookup: vi.fn(),
}))

const { mockShowConfirm } = vi.hoisted(() => ({ mockShowConfirm: vi.fn(async () => true) }))

vi.mock('@/composables/useConfirm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/composables/useConfirm')>()),
  showConfirm: mockShowConfirm,
}))

vi.mock('@/services/api', () => ({
  apiService: {
    getQualityProfiles: vi.fn(async () => []),
    getImageUrl: vi.fn((url: string) => url || 'https://via.placeholder.com/300x450?text=No+Image'),
    getBootstrapConfig: vi.fn(async () => ({})),
    getStartupConfig: vi.fn(async () => ({})),
    getApplicationSettings: vi.fn(async () => ({})),
    getAudiobookDeleteCapabilities: mockGetAudiobookDeleteCapabilities,
    getAuthorLookup: mockGetAuthorLookup,
  },
}))

type AudiobooksVm = {
  setGroupBy?: (value: string, options?: { brokenOnly?: boolean }) => Promise<void> | void
  audiobooks?: Array<{ id: number; title?: string }>
  groupedCollections?: Array<{ name: string; count: number; coverUrl?: string }>
  showItemDetails?: boolean
  groupBy?: string
  visibleRange?: { start: number; end: number }
  selectedFilterId?: string | null
  sortKey?: string
  sortOrder?: 'asc' | 'desc'
  sortKeyProxy?: string
  sortOptions?: Array<{ value: string; label: string }>
  confirmDelete?: (audiobook: import('@/types').Audiobook) => Promise<void>
  deleteTarget?: import('@/types').Audiobook | null
  deleteCapabilities?: import('@/types').AudiobookDeleteCapabilities | null
  showDeleteDialog?: boolean
}

const getVm = (wrapper: ReturnType<typeof mount>) => wrapper.vm as unknown as AudiobooksVm

async function mountLibrary(
  library: Array<{ id: number; title: string; brokenReasons: string[]; [key: string]: unknown }>,
  path = '/audiobooks',
) {
  if (
    typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
  ) {
    ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      disconnect() {}
    }
  }
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
    ],
  })
  await router.push(path)
  await router.isReady().catch(() => {})
  const store = useLibraryStore()
  store.audiobooks = library.map((b) => ({
    authors: ['Author'],
    files: [],
    ...b,
  })) as unknown as import('@/types').Audiobook[]
  store.fetchLibrary = vi.fn(async () => undefined)
  const wrapper = mount(AudiobooksView, {
    global: {
      plugins: [pinia, router],
      stubs: [
        'BulkEditModal',
        'EditAudiobookModal',
        'CustomFilterModal',
        'FiltersDropdown',
        'CustomSelect',
      ],
    },
  })
  await new Promise((r) => setTimeout(r, 0))
  return { wrapper, router }
}

const shownIds = (wrapper: ReturnType<typeof mount>) =>
  (getVm(wrapper).audiobooks ?? []).map((b) => b.id).sort()

const clickSelectAll = async (wrapper: ReturnType<typeof mount>) => {
  const button = wrapper.findAll('button.toolbar-btn').find((b) => b.text() === 'Select All')
  expect(button).toBeDefined()
  await button!.trigger('click')
  await wrapper.vm.$nextTick()
}

describe('AudiobooksView', () => {
  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    mockGetAudiobookDeleteCapabilities.mockReset()
    mockGetAudiobookDeleteCapabilities.mockResolvedValue({
      canRemoveFromLibrary: true,
      canDeleteTrackedFiles: true,
      canDeleteFolder: true,
      reason: null,
      fallbackAction: 'RemoveFromLibraryOnly',
    })
  })

  it('shows extra details in grid view when showItemDetails is enabled', async () => {
    // ensure ResizeObserver is defined for the mount in vtu
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    // Minimal WebSocket stub so SignalRService doesn't throw during tests
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 123,
        title: 'The Test Book',
        authors: ['Test Author'],
        narrators: ['Test Narrator'],
        publisher: 'Test Publisher',
        publishYear: 2020,
        imageUrl: 'https://example.com/cover.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    // Persist 'showItemDetails' so component mounts with details on
    localStorage.setItem('listenarr.showItemDetails', 'true')
    // Prevent real fetchLibrary from running during mount (we set audiobooks directly)
    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    // Find the rendered extra details block under the poster in the grid
    const bottomDetails = wrapper.find('.grid-bottom-details')
    expect(bottomDetails.exists()).toBe(true)
    expect(wrapper.text()).toContain('The Test Book')
    expect(wrapper.text()).toContain('Test Author')
    expect(wrapper.text()).toContain('Test Narrator')
    expect(wrapper.text()).toContain('Test Publisher')
    expect(wrapper.text()).toContain('2020')
  })

  it('sorts by canonical date added with unknown dates last', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      { id: 1, title: 'Oldest', authors: ['A'], added: '2023-01-01T00:00:00Z', files: [] },
      { id: 2, title: 'Newest', authors: ['A'], added: '2025-06-01T00:00:00Z', files: [] },
      { id: 3, title: 'Middle', authors: ['A'], added: '2024-03-15T00:00:00Z', files: [] },
      { id: 4, title: 'Unknown', authors: ['A'], added: null, files: [] },
    ] as import('@/types').Audiobook[]
    store.fetchLibrary = vi.fn(async () => undefined)

    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const vm = getVm(wrapper)
    await vm.setGroupBy?.('books')
    await wrapper.vm.$nextTick()
    expect(vm.sortOptions?.map((option) => option.value)).toContain('added')

    vm.sortKey = 'added'
    vm.sortOrder = 'desc'
    await wrapper.vm.$nextTick()
    expect(vm.audiobooks?.map((book) => book.title)).toEqual([
      'Newest',
      'Middle',
      'Oldest',
      'Unknown',
    ])

    vm.sortOrder = 'asc'
    await wrapper.vm.$nextTick()
    expect(vm.audiobooks?.map((book) => book.title)).toEqual([
      'Oldest',
      'Middle',
      'Newest',
      'Unknown',
    ])

    vm.sortKey = 'title'
    vm.sortOrder = 'asc'
    vm.sortKeyProxy = 'added'
    await wrapper.vm.$nextTick()
    expect(vm.sortKey).toBe('added')
    expect(vm.sortOrder).toBe('desc')

    const year = new Date().getFullYear()
    store.audiobooks = [
      {
        id: 1,
        title: 'Old publication',
        added: new Date(year, 0, 2).toISOString(),
        publishYear: '1900',
      },
      { id: 2, title: 'Previous year', added: new Date(year - 1, 0, 2).toISOString() },
      {
        id: 3,
        title: 'Old addition',
        added: new Date(year - 2, 0, 2).toISOString(),
        publishYear: String(year),
      },
      { id: 4, title: 'Unknown addition', added: null, publishYear: String(year) },
    ] as import('@/types').Audiobook[]
    vm.selectedFilterId = 'recent'
    await wrapper.vm.$nextTick()
    expect(vm.audiobooks?.map((book) => book.title)).toEqual(['Old publication', 'Previous year'])
  })

  it('ignores stale delete capabilities when a newer audiobook becomes the target', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const books = [
      { id: 1, title: 'First', authors: ['Author'], files: [] },
      { id: 2, title: 'Second', authors: ['Author'], files: [] },
    ] as unknown as import('@/types').Audiobook[]
    const store = useLibraryStore()
    store.audiobooks = books
    store.fetchLibrary = vi.fn(async () => undefined)

    let resolveFirst!: (value: import('@/types').AudiobookDeleteCapabilities) => void
    let resolveSecond!: (value: import('@/types').AudiobookDeleteCapabilities) => void
    mockGetAudiobookDeleteCapabilities
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )

    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const vm = getVm(wrapper)

    const firstRequest = vm.confirmDelete?.(books[0]!)
    const secondRequest = vm.confirmDelete?.(books[1]!)
    resolveSecond({
      canRemoveFromLibrary: true,
      canDeleteTrackedFiles: false,
      canDeleteFolder: false,
      reason: 'Second target is protected.',
      fallbackAction: 'RemoveFromLibraryOnly',
    })
    await secondRequest
    resolveFirst({
      canRemoveFromLibrary: true,
      canDeleteTrackedFiles: true,
      canDeleteFolder: true,
      reason: 'Stale first target.',
      fallbackAction: 'RemoveFromLibraryOnly',
    })
    await firstRequest

    expect(vm.deleteTarget?.id).toBe(2)
    expect(vm.deleteCapabilities?.reason).toBe('Second target is protected.')
    expect(vm.showDeleteDialog).toBe(true)
  })
})

describe('AudiobooksView Grouping', () => {
  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    mockGetAuthorLookup.mockReset()
  })

  it('groups audiobooks by author when groupBy is authors', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Book 1',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover1.jpg',
        files: [],
      },
      {
        id: 2,
        title: 'Book 2',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover2.jpg',
        files: [],
      },
      {
        id: 3,
        title: 'Book 3',
        authors: ['Author B'],
        series: 'Series 2',
        imageUrl: 'cover3.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    // Set groupBy to authors
    const vm = getVm(wrapper)
    await vm.setGroupBy?.('authors')
    await wrapper.vm.$nextTick()

    const groupedCollections = vm.groupedCollections ?? []
    expect(groupedCollections).toHaveLength(2)
    expect(groupedCollections.find((g) => g.name === 'Author A')).toEqual({
      name: 'Author A',
      count: 2,
      coverUrl: undefined,
    })
    expect(groupedCollections.find((g) => g.name === 'Author B')).toEqual({
      name: 'Author B',
      count: 1,
      coverUrl: undefined,
    })

    // Default sorting when grouped by authors should be author-last ascending
    expect((vm as unknown).sortKey).toBe('author-last')
    expect((vm as unknown).sortOrder).toBe('asc')
  })

  it('uses only the matching author ASIN when the stored ASIN list is misaligned', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'A Book With Three Authors',
        authors: ['Jane Doe', 'John Smith', 'Kim Lee'],
        // Only the first and third authors resolved. Pairing John with list position
        // one would hand him Kim Lee's picture.
        authorAsins: ['B00JANEDOE', 'B00KIMLEE1'],
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    const vm = getVm(wrapper)
    await vm.setGroupBy?.('authors')
    await wrapper.vm.$nextTick()

    const collections = vm.groupedCollections ?? []
    // The list cannot prove which ASIN belongs to whom, so no card may borrow one;
    // the per-author portrait is fetched by name instead.
    expect(collections.find((g) => g.name === 'Jane Doe')?.coverUrl).toBeUndefined()
    expect(collections.find((g) => g.name === 'John Smith')?.coverUrl).toBeUndefined()
    expect(collections.find((g) => g.name === 'Kim Lee')?.coverUrl).toBeUndefined()
  })

  it.each([
    ['incomplete', ['B00KIMLEE1']],
    ['reordered', ['B00KIMLEE1', 'B00JOHNSMITH']],
    ['equal length', ['B00JOHNSMITH', 'B00KIMLEE1']],
  ])(
    'uses the name lookup portrait when the legacy ASIN list is %s',
    async (_label, authorAsins) => {
      if (
        typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver ===
        'undefined'
      ) {
        ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
          observe() {}
          disconnect() {}
        }
      }
      if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
        ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
          /* noop */
        }
      }

      class ImmediateIntersectionObserver {
        private readonly callback: IntersectionObserverCallback

        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback
        }

        observe(target: Element) {
          this.callback(
            [{ isIntersecting: true, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          )
        }

        unobserve() {}
        disconnect() {}
      }

      ;(globalThis as unknown as Record<string, unknown>).IntersectionObserver =
        ImmediateIntersectionObserver
      const cachedPath = '/config/cache/images/authors/B00JOHNSMITH.jpg'
      mockGetAuthorLookup.mockReset()
      mockGetAuthorLookup.mockResolvedValue({
        asin: 'B00JOHNSMITH',
        name: 'John Smith',
        image: 'https://audible.example/john-smith.jpg',
        cachedPath,
      })

      const pinia = createPinia()
      setActivePinia(pinia)
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/', name: 'home', component: { template: '<div />' } },
          { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
        ],
      })
      await router.push('/audiobooks')
      await router.isReady().catch(() => {})

      const store = useLibraryStore()
      store.audiobooks = [
        {
          id: 1,
          title: 'A Partially Resolved Book',
          // Equal lengths cannot establish a name-to-ASIN association after an edit
          // or rescan. The observer must still resolve John's portrait by name.
          authors: ['John Smith', 'Kim Lee'],
          authorAsins,
          files: [],
        },
      ] as unknown as import('@/types').Audiobook[]

      store.fetchLibrary = vi.fn(async () => undefined)
      const wrapper = mount(AudiobooksView, {
        attachTo: document.body,
        global: {
          plugins: [pinia, router],
          stubs: [
            'BulkEditModal',
            'EditAudiobookModal',
            'CustomFilterModal',
            'FiltersDropdown',
            'CustomSelect',
          ],
        },
      })
      await new Promise((r) => setTimeout(r, 0))

      const vm = getVm(wrapper)
      await vm.setGroupBy?.('authors')
      await wrapper.vm.$nextTick()
      await flushPromises()

      expect(mockGetAuthorLookup).toHaveBeenCalledWith('John Smith')
      const portrait = wrapper.find('.author-cover')
      expect(portrait.exists()).toBe(true)
      expect(portrait.attributes('src')).toBe(cachedPath)

      wrapper.unmount()
      delete (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver
    },
  )

  it('groups audiobooks by series when groupBy is series', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Book 1',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover1.jpg',
        files: [],
      },
      {
        id: 2,
        title: 'Book 2',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover2.jpg',
        files: [],
      },
      {
        id: 3,
        title: 'Book 3',
        authors: ['Author B'],
        series: 'Series 2',
        imageUrl: 'cover3.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    // Set groupBy to series
    const vm = getVm(wrapper)
    await vm.setGroupBy?.('series')
    await wrapper.vm.$nextTick()

    const groupedCollections = vm.groupedCollections ?? []
    expect(groupedCollections).toHaveLength(2)
    expect(groupedCollections.find((g) => g.name === 'Series 1')).toEqual({
      name: 'Series 1',
      count: 2,
      coverUrls: ['cover1.jpg', 'cover2.jpg'],
    })
    expect(groupedCollections.find((g) => g.name === 'Series 2')).toEqual({
      name: 'Series 2',
      count: 1,
      coverUrls: ['cover3.jpg'],
    })
  })

  it('updates toolbar sort options and sorts grouped collections by count/name depending on grouping', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      { id: 1, title: 'A1', authors: ['Author A'], series: 'Series X', imageUrl: 'c1', files: [] },
      { id: 2, title: 'A2', authors: ['Author A'], series: 'Series X', imageUrl: 'c2', files: [] },
      { id: 3, title: 'B1', authors: ['Author B'], series: 'Series Y', imageUrl: 'c3', files: [] },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    const vm = wrapper.vm as unknown as unknown

    // Switch to authors grouping and verify sortOptions exposed for collections
    await vm.setGroupBy('authors')
    await wrapper.vm.$nextTick()

    const optValues = (vm.sortOptions || []).map((o: unknown) => o.value)
    expect(optValues).toContain('author-last')
    expect(optValues).toContain('author-first')
    expect(optValues).toContain('count')

    // Default sorting when grouped by authors should be author-last ascending
    expect((vm as unknown).sortKey).toBe('author-last')
    expect((vm as unknown).sortOrder).toBe('asc')

    // CustomSelect should not be marked "active" for the default author sort
    const csStub = wrapper.find('custom-select-stub')
    expect(csStub.exists()).toBe(true)
    expect(csStub.attributes('active')).toBe('false')

    // Sort collections by count descending (non-default) — control should become active
    vm.sortKey = 'count'
    vm.sortOrder = 'desc'
    await wrapper.vm.$nextTick()
    expect(wrapper.find('custom-select-stub').attributes('active')).toBe('true')
    expect(vm.groupedCollections[0].name).toBe('Author A')

    // Sort collections by author-last ascending (back to default) — control should be inactive
    vm.sortKey = 'author-last'
    vm.sortOrder = 'asc'
    await wrapper.vm.$nextTick()
    expect(wrapper.find('custom-select-stub').attributes('active')).toBe('false')
    expect(vm.groupedCollections[0].name).toBe('Author A')

    // Switch to series grouping and verify options
    await vm.setGroupBy('series')
    await wrapper.vm.$nextTick()
    const seriesOpt = (vm.sortOptions || []).map((o: unknown) => o.value)
    expect(seriesOpt).toContain('title')
    expect(seriesOpt).toContain('count')
    expect(seriesOpt).not.toContain('author-last')

    // Series default should be `title` ascending and the control should NOT be active
    expect((vm as unknown).sortKey).toBe('title')
    expect((vm as unknown).sortOrder).toBe('asc')
    expect(wrapper.find('custom-select-stub').attributes('active')).toBe('false')

    // Sort series by count ascending (non-default)
    vm.sortKey = 'count'
    vm.sortOrder = 'asc'
    await wrapper.vm.$nextTick()
    expect(wrapper.find('custom-select-stub').attributes('active')).toBe('true')
    expect(vm.groupedCollections[0].name).toBe('Series Y')
  })

  it('shows individual books when groupBy is books', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Book 1',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover1.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    // Ensure groupBy is 'books'
    localStorage.setItem('listenarr.groupBy', 'books')
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    // groupBy defaults to 'books'
    const vm = getVm(wrapper)
    const groupedCollections = vm.groupedCollections ?? []
    expect(groupedCollections).toHaveLength(0)
  })

  it("'Clear Filters' button resets search, custom filter and builtin filters", async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    // single audiobook that would be shown when no filters/search applied
    store.audiobooks = [
      { id: 1, title: 'Visible Book', authors: ['Author A'], imageUrl: 'c1', files: [] },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })

    const vm = wrapper.vm as unknown as unknown

    // Apply a search that yields no results and a custom filter selection
    vm.searchQuery = 'no-match-query'
    vm.selectedFilterId = 'custom-1'
    vm.filterMonitored = 'monitored'
    await wrapper.vm.$nextTick()

    // Should show the 'No audiobooks match your filters' empty state
    expect(wrapper.text()).toContain('No audiobooks match your filters')

    // Click the Clear Filters button and verify everything resets
    const clearBtn = wrapper.find('button.btn.btn-primary')
    expect(clearBtn.exists()).toBe(true)
    expect(clearBtn.text()).toContain('Clear Filters')

    await clearBtn.trigger('click')
    await wrapper.vm.$nextTick()

    expect(vm.searchQuery).toBe('')
    expect(vm.selectedFilterId).toBeNull()
    expect(vm.filterMonitored).toBe('all')

    // After clearing, the audiobook should be visible again
    expect(wrapper.text()).toContain('Visible Book')
  })

  it('route query group parameter overrides stored preference on initial load', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    // Simulate previous preference saved as 'series'
    localStorage.setItem('listenarr.groupBy', 'series')
    // Navigate to audiobooks with explicit group=books in URL
    await router.push({ path: '/audiobooks', query: { group: 'books' } })
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Book 1',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover1.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    // Expect the component to use the route query 'books' despite stored 'series'
    expect((wrapper.vm as unknown as { groupBy: string }).groupBy).toBe('books')
  })

  it('resets the virtual range when returning to books grouping', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push({ path: '/audiobooks', query: { group: 'authors' } })
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = Array.from({ length: 50 }, (_, index) => ({
      id: index + 1,
      title: `Book ${index + 1}`,
      authors: [`Author ${index % 5}`],
      imageUrl: `cover${index + 1}.jpg`,
      files: [],
    })) as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    const vm = getVm(wrapper)
    vm.visibleRange = { start: 40, end: 50 }
    await vm.setGroupBy?.('books')
    await wrapper.vm.$nextTick()

    expect(vm.groupBy).toBe('books')
    expect(vm.visibleRange?.start).toBe(0)
  })

  it('clears selection when changing grouping mode', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Book 1',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover1.jpg',
        files: [],
      },
      {
        id: 2,
        title: 'Book 2',
        authors: ['Author B'],
        series: 'Series 2',
        imageUrl: 'cover2.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    // Select one item
    store.toggleSelection(1)
    expect(store.selectedIds.size).toBeGreaterThan(0)

    // Switch group and expect selection cleared
    const vm = getVm(wrapper)
    await vm.setGroupBy?.('authors')
    await wrapper.vm.$nextTick()
    expect(store.selectedIds.size).toBe(0)
  })

  it('shows Repair Selected with the number of selected books', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Book 1',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover1.jpg',
        files: [],
      },
      {
        id: 2,
        title: 'Book 2',
        authors: ['Author B'],
        series: 'Series 2',
        imageUrl: 'cover2.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    store.toggleSelection(1)
    store.toggleSelection(2)
    await wrapper.vm.$nextTick()

    const repair = wrapper.get('button.repair-btn')
    expect(repair.text()).toContain('Repair Selected (2)')
  })

  describe('Broken books group', () => {
    // brokenReasons come from the server
    const books = [
      { id: 1, title: 'Fine', brokenReasons: [] },
      { id: 2, title: 'No ASIN', brokenReasons: ['missing_asin'] },
      {
        id: 3,
        title: '',
        brokenReasons: ['missing_title', 'missing_region'],
      },
      { id: 4, title: 'Also fine', brokenReasons: [] },
    ]

    beforeEach(() => {
      localStorage.removeItem('listenarr.groupBy')
    })

    afterEach(() => {
      // The group is remembered: later tests must not open on it
      localStorage.removeItem('listenarr.groupBy')
    })

    it('lists only the books the server gives reasons for, from the last item of the group menu', async () => {
      const { wrapper, router } = await mountLibrary(books)

      await wrapper.get('.group-btn').trigger('click')
      expect(wrapper.findAll('.group-menu .menu-item').map((i) => i.text())).toEqual([
        'Books',
        'Authors',
        'Series',
        'Broken books',
      ])
      await wrapper.get('[data-testid="group-broken"]').trigger('click')
      await new Promise((r) => setTimeout(r, 0))

      expect(shownIds(wrapper)).toEqual([2, 3])
      expect(wrapper.get('.group-btn').text()).toContain('Broken books')
      expect(router.currentRoute.value.query.group).toBe('broken')
      expect(localStorage.getItem('listenarr.groupBy')).toBe('broken')

      await getVm(wrapper).setGroupBy?.('books')
      await new Promise((r) => setTimeout(r, 0))
      expect(shownIds(wrapper)).toEqual([1, 2, 3, 4])
      expect(router.currentRoute.value.query.group).toBe('books')
    })

    it("shows each book's reasons as the server gives them, only in the broken group", async () => {
      const { wrapper } = await mountLibrary(books, '/audiobooks?group=broken')

      const tagsPerBook = wrapper
        .findAll('[data-testid="broken-reasons"]')
        .map((r) => r.findAll('.broken-reason').map((tag) => tag.text()))
      expect(tagsPerBook).toEqual(expect.arrayContaining([['No ASIN'], ['No title', 'No region']]))

      await getVm(wrapper).setGroupBy?.('books')
      await new Promise((r) => setTimeout(r, 0))
      expect(wrapper.find('[data-testid="broken-reasons"]').exists()).toBe(false)
    })

    it('opens on the broken books from the address', async () => {
      const { wrapper } = await mountLibrary(books, '/audiobooks?group=broken')

      expect(shownIds(wrapper)).toEqual([2, 3])
    })

    it('selects only the broken books with Select All, so Repair leaves the healthy ones out', async () => {
      const { wrapper } = await mountLibrary(books, '/audiobooks?group=broken')

      await clickSelectAll(wrapper)

      expect([...useLibraryStore().selectedIds].sort()).toEqual([2, 3])
      expect(wrapper.get('button.repair-btn').text()).toContain('Repair Selected (2)')
    })

    it('still selects every book with Select All outside the broken group', async () => {
      const { wrapper } = await mountLibrary(books)

      await clickSelectAll(wrapper)

      expect([...useLibraryStore().selectedIds].sort()).toEqual([1, 2, 3, 4])
    })

    it('says when no book is broken, keeps the group menu and offers all books', async () => {
      const { wrapper } = await mountLibrary([books[0]!], '/audiobooks?group=broken')

      expect(wrapper.text()).toContain('No broken books')
      expect(wrapper.find('.group-btn').exists()).toBe(true)
    })
  })

  it('series bottom placard is only visible when showItemDetails is enabled', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }

    // Ensure persisted item details are cleared for this test (deterministic)
    localStorage.setItem('listenarr.showItemDetails', 'false')

    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Book 1',
        authors: ['Author A'],
        series: 'Series 1',
        imageUrl: 'cover1.jpg',
        files: [],
      },
      {
        id: 2,
        title: 'Book 2',
        authors: ['Author B'],
        series: 'Series 2',
        imageUrl: 'cover2.jpg',
        files: [],
      },
    ] as unknown as import('@/types').Audiobook[]

    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    // Set groupBy to series
    const vm = getVm(wrapper)
    await vm.setGroupBy?.('series')
    await wrapper.vm.$nextTick()

    // By default, details should be hidden and placard not present
    expect(vm.showItemDetails).toBe(false)
    expect(wrapper.find('.series-bottom-placard').exists()).toBe(false)

    // Enable details and confirm placard is shown
    if (vm) {
      vm.showItemDetails = true
    }
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.series-bottom-placard').exists()).toBe(true)
  })

  it('opens Organize from Repair at once, the library refreshed behind it', async () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        disconnect() {}
      }
    }
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/audiobooks', name: 'audiobooks', component: AudiobooksView }],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})
    const store = useLibraryStore()
    store.audiobooks = [
      { id: 123, title: 'The Test Book', authors: ['Test Author'], files: [] },
    ] as unknown as import('@/types').Audiobook[]
    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
          'RepairBooksModal',
          'RenamePreviewModal',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))
    // The library's refresh held (a big library)
    let endRefresh!: () => void
    store.fetchLibrary = vi.fn(() => new Promise<void>((resolve) => (endRefresh = resolve)))

    wrapper.findComponent({ name: 'RepairBooksModal' }).vm.$emit('organize', [123])
    await flushPromises()

    const organize = wrapper.findComponent({ name: 'RenamePreviewModal' })
    expect(organize.props('visible')).toBe(true)
    expect(organize.props('audiobookIds')).toEqual([123])
    expect(store.fetchLibrary).toHaveBeenCalledTimes(1)
    endRefresh()
  })
})

describe('AudiobooksView Select All', () => {
  const library = [
    { id: 1, title: 'Alpha one', brokenReasons: [], monitored: true },
    { id: 2, title: 'Alpha two', brokenReasons: [], monitored: false },
    { id: 3, title: 'Beta three', brokenReasons: [], monitored: false },
    { id: 4, title: 'Beta four', brokenReasons: [], monitored: true },
  ]

  beforeEach(() => {
    localStorage.removeItem('listenarr.searchQuery')
    localStorage.removeItem('listenarr.groupBy')
    mockShowConfirm.mockClear()
  })

  afterEach(() => {
    localStorage.removeItem('listenarr.searchQuery')
    localStorage.removeItem('listenarr.groupBy')
  })

  it('selects only the books matching the search', async () => {
    localStorage.setItem('listenarr.searchQuery', 'alpha')
    const { wrapper } = await mountLibrary(library)
    expect(shownIds(wrapper)).toEqual([1, 2])

    await clickSelectAll(wrapper)

    expect([...useLibraryStore().selectedIds].sort()).toEqual([1, 2])
  })

  it('selects only the books matching the active filter', async () => {
    const { wrapper } = await mountLibrary(library)
    getVm(wrapper).selectedFilterId = 'unmonitored'
    await wrapper.vm.$nextTick()
    expect(shownIds(wrapper)).toEqual([2, 3])

    await clickSelectAll(wrapper)

    expect([...useLibraryStore().selectedIds].sort()).toEqual([2, 3])
  })

  it('selects only the filtered books in the Authors group', async () => {
    const { wrapper } = await mountLibrary(library)
    getVm(wrapper).selectedFilterId = 'monitored'
    await getVm(wrapper).setGroupBy?.('authors')
    await wrapper.vm.$nextTick()
    expect(shownIds(wrapper)).toEqual([1, 4])

    await clickSelectAll(wrapper)

    expect([...useLibraryStore().selectedIds].sort()).toEqual([1, 4])
  })

  it('deletes only the filtered books after Select All', async () => {
    const { wrapper } = await mountLibrary(library)
    const store = useLibraryStore()
    store.bulkRemoveFromLibrary = vi.fn(async () => ({ success: true, deletedCount: 2 }))
    getVm(wrapper).selectedFilterId = 'unmonitored'
    await wrapper.vm.$nextTick()
    expect(shownIds(wrapper)).toEqual([2, 3])

    await clickSelectAll(wrapper)
    const deleteButton = wrapper
      .findAll('button.toolbar-btn')
      .find((b) => b.text().startsWith('Delete Selected'))
    expect(deleteButton!.text()).toContain('Delete Selected (2)')
    await deleteButton!.trigger('click')
    await flushPromises()

    expect(store.bulkRemoveFromLibrary).toHaveBeenCalledTimes(1)
    expect(
      [...(vi.mocked(store.bulkRemoveFromLibrary).mock.calls[0]![0] as number[])].sort(),
    ).toEqual([2, 3])
  })

  // Read from the rendered cards, not from the view's own book list that Select All reads
  const cardBadgeCounts = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAll('.collection-card .series-count-badge').map((badge) => badge.text())

  it('selects only the books that have a series card in the Series group', async () => {
    const { wrapper } = await mountLibrary([
      {
        id: 1,
        title: 'Alpha one',
        brokenReasons: [],
        series: 'Series One',
        imageUrl: 'https://example.invalid/cover1.jpg',
      },
      {
        id: 2,
        title: 'Alpha two',
        brokenReasons: [],
        series: 'Series One',
        imageUrl: 'https://example.invalid/cover2.jpg',
      },
      { id: 3, title: 'Beta three', brokenReasons: [] },
      { id: 4, title: 'Beta four', brokenReasons: [] },
    ])
    await getVm(wrapper).setGroupBy?.('series')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.collection-card')).toHaveLength(1)
    expect(wrapper.get('.collection-card').text()).toContain('Series One')
    expect(cardBadgeCounts(wrapper)).toEqual(['2'])

    await clickSelectAll(wrapper)

    expect([...useLibraryStore().selectedIds].sort()).toEqual([1, 2])
  })

  it('selects only the books that have an author card in the Authors group', async () => {
    const { wrapper } = await mountLibrary([
      { id: 1, title: 'Alpha one', brokenReasons: [], authors: ['Author One'] },
      { id: 2, title: 'Alpha two', brokenReasons: [], authors: ['Author One'] },
      { id: 3, title: 'Beta three', brokenReasons: [], authors: [] },
      { id: 4, title: 'Beta four', brokenReasons: [], authors: [] },
    ])
    await getVm(wrapper).setGroupBy?.('authors')
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.collection-card')).toHaveLength(1)
    expect(wrapper.get('[data-author-name]').attributes('data-author-name')).toBe('Author One')
    expect(cardBadgeCounts(wrapper)).toEqual(['2'])

    await clickSelectAll(wrapper)

    expect([...useLibraryStore().selectedIds].sort()).toEqual([1, 2])
  })
})

describe('AudiobooksView list-view virtual scroll', () => {
  type ScrollVm = {
    viewMode: 'grid' | 'list'
    showItemDetails: boolean
    measuredRowHeight: number | null
    visibleRange: { start: number; end: number }
    totalHeight: number
    getRowHeight: () => number
    updateVisibleRange: () => void
    onScroll: () => void
    sortKey: string
    sortOrder: 'asc' | 'desc'
  }

  const ensureBrowserGlobals = () => {
    if (
      typeof (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver === 'undefined'
    ) {
      ;(globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    }
    if (typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'undefined') {
      ;(globalThis as unknown as Record<string, unknown>).WebSocket = function () {
        /* noop */
      }
    }
  }

  const mountListView = async (count: number) => {
    ensureBrowserGlobals()
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/audiobooks', name: 'audiobooks', component: AudiobooksView },
      ],
    })
    await router.push('/audiobooks')
    await router.isReady().catch(() => {})

    const store = useLibraryStore()
    store.audiobooks = Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      title: `Book ${index + 1}`,
      authors: [`Author ${index % 5}`],
      imageUrl: `cover${index + 1}.jpg`,
      files: [],
    })) as unknown as import('@/types').Audiobook[]
    store.fetchLibrary = vi.fn(async () => undefined)

    localStorage.setItem('listenarr.groupBy', 'books')
    localStorage.setItem('listenarr.showItemDetails', 'false')

    const wrapper = mount(AudiobooksView, {
      global: {
        plugins: [pinia, router],
        stubs: [
          'BulkEditModal',
          'EditAudiobookModal',
          'CustomFilterModal',
          'FiltersDropdown',
          'CustomSelect',
        ],
      },
    })
    await new Promise((r) => setTimeout(r, 0))

    const vm = wrapper.vm as unknown as ScrollVm
    vm.viewMode = 'list'
    await new Promise((r) => setTimeout(r, 0))
    return { wrapper, vm, store }
  }

  beforeEach(() => {
    localStorage.clear()
  })

  it('uses a fixed list row height and ignores a stale grid measuredRowHeight (no oversized scroll area)', async () => {
    const { vm } = await mountListView(50)

    // Simulate an inflated grid measurement leaking into list view via the shared ref.
    vm.measuredRowHeight = 240

    expect(vm.viewMode).toBe('list')
    // Must be the fixed list constant, not the leaked 240px grid measurement.
    expect(vm.getRowHeight()).toBe(80)
  })

  it('uses a taller fixed row height when show-details is enabled', async () => {
    const { vm } = await mountListView(10)

    vm.showItemDetails = true
    await new Promise((r) => setTimeout(r, 0))

    expect(vm.getRowHeight()).toBe(120)
  })

  it('reserves space for the list header in totalHeight so the last row stays reachable', async () => {
    const { vm } = await mountListView(50)

    // n rows (80px) plus the always-present column header (40px). Without
    // reserving the header height the last row sits below the scrollable area
    // and cannot be fully scrolled into view.
    expect(vm.totalHeight).toBe(80 * 50 + 40)
  })

  it('keeps the list scroll geometry stable when the sort order changes (sort-then-scroll)', async () => {
    const { vm } = await mountListView(50)

    // Simulate a tall row having been sampled, then the user re-sorts (e.g. Author
    // Z->A). The reorder must not let that stale sample — or the reshuffle of which
    // row renders first — change the fixed list row height or the scroll area; that
    // interaction was what locked up the page on the next scroll.
    vm.measuredRowHeight = 240
    vm.sortKey = 'author-last'
    vm.sortOrder = 'desc'
    await new Promise((r) => setTimeout(r, 0))

    expect(vm.sortOrder).toBe('desc')
    expect(vm.getRowHeight()).toBe(80)
    expect(vm.totalHeight).toBe(80 * 50 + 40)
  })

  it('does not reassign visibleRange when the computed range is unchanged', async () => {
    const { vm } = await mountListView(50)

    vm.updateVisibleRange()
    const firstRange = vm.visibleRange
    vm.updateVisibleRange()
    const secondRange = vm.visibleRange

    // Stable identity → no needless watcher fires / re-renders on every scroll tick.
    expect(secondRange).toBe(firstRange)
  })

  it('coalesces rapid scroll events into a single animation frame', async () => {
    const { vm } = await mountListView(50)

    const rafCallbacks: FrameRequestCallback[] = []
    const rafSpy = vi
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb)
        return rafCallbacks.length
      })

    try {
      vm.onScroll()
      vm.onScroll()
      vm.onScroll()
      // Three scroll events, one scheduled frame.
      expect(rafSpy).toHaveBeenCalledTimes(1)

      // Flushing the frame allows the next scroll to schedule again.
      rafCallbacks[0]?.(0)
      vm.onScroll()
      expect(rafSpy).toHaveBeenCalledTimes(2)
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('widens the visible slice to the rows scrolled into view', async () => {
    const { wrapper, vm } = await mountListView(50)
    const el = wrapper.find('.audiobooks-scroll-container').element as HTMLElement
    // jsdom has no layout, so force the scroll geometry the math reads.
    Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(el, 'scrollTop', { value: 800, configurable: true })

    vm.updateVisibleRange()

    // scrollTop 800 / 80px rows = row 10, ±BUFFER_ROWS(2), 10 viewport rows.
    expect(vm.visibleRange).toEqual({ start: 8, end: 22 })
  })

  it('applies the new range only when the scheduled animation frame runs', async () => {
    const { wrapper, vm } = await mountListView(50)
    const el = wrapper.find('.audiobooks-scroll-container').element as HTMLElement
    Object.defineProperty(el, 'clientHeight', { value: 800, configurable: true })
    Object.defineProperty(el, 'scrollTop', { value: 800, configurable: true })

    const frames: FrameRequestCallback[] = []
    const rafSpy = vi
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        frames.push(cb)
        return frames.length
      })

    try {
      const before = { ...vm.visibleRange }
      vm.onScroll()
      // Deferred: nothing changes until the frame fires.
      expect(vm.visibleRange).toEqual(before)

      frames[0]?.(0)
      expect(vm.visibleRange).toEqual({ start: 8, end: 22 })
    } finally {
      rafSpy.mockRestore()
    }
  })

  it('cancels a pending scroll animation frame on unmount', async () => {
    const { wrapper, vm } = await mountListView(50)

    const rafSpy = vi
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation(() => 123 as unknown as number)
    const cancelSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {})

    try {
      vm.onScroll() // schedules frame 123 (mock never runs it)
      wrapper.unmount()
      expect(cancelSpy).toHaveBeenCalledWith(123)
    } finally {
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
    }
  })
})
