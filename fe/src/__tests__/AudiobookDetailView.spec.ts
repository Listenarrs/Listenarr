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
import { defineComponent, Transition } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { describe, it, beforeEach, expect, vi } from 'vitest'
import { API_BASE_PATH } from '@/services/apiBase'
import { useLibraryStore } from '@/stores/library'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useScanNotificationsStore } from '@/stores/scanNotifications'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import { apiService, ensureImageCached } from '@/services/api'
import AudiobookDetailViewCmp from '@/views/library/AudiobookDetailView.vue'
const routerPushMock = vi.fn()
const routeParams = vi.hoisted(() => ({ id: '5' }))
// Mock useRoute to provide params for the detail view
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: routeParams }),
  useRouter: () => ({ push: routerPushMock }),
  // Repair Books asks before the page is left while it repairs
  onBeforeRouteLeave: vi.fn(),
}))

// Mock api service ensureImageCached and getImageUrl
vi.mock('@/services/api', () => ({
  apiService: {
    getImageUrl: vi.fn((url: string) => url || 'https://via.placeholder.com/300x450?text=No+Image'),
    previewLibraryPath: vi.fn(async () => ({
      fullPath: '/library/Preview',
      relativePath: 'Preview',
      root: '/library',
    })),
    getQualityProfiles: vi.fn(async () => []),
    getLibrary: vi.fn(async () => []),
    getAudiobook: vi.fn(async () => undefined),
    scanAudiobook: vi.fn(),
    getWeakStorageMissingFiles: vi.fn(async () => ({ items: [] })),
    confirmWeakStorageMissingFiles: vi.fn(),
  },
  ensureImageCached: vi.fn(async () => true),
}))

// Mock signalr service to provide missing hooks (e.g., onScanJobUpdate)
vi.mock('@/services/signalr', () => ({
  signalRService: {
    connect: vi.fn(async () => undefined),
    onQueueUpdate: vi.fn(() => () => undefined),
    onFilesRemoved: vi.fn(() => () => undefined),
    onToast: vi.fn(() => () => undefined),
    onAudiobookUpdate: vi.fn(() => () => undefined),
    onDownloadUpdate: vi.fn(() => () => undefined),
    onDownloadsList: vi.fn(() => () => undefined),
    onScanJobUpdate: vi.fn(() => () => undefined),
  },
}))

describe('AudiobookDetailView image recache behavior', () => {
  beforeEach(() => {
    const pinia = createPinia()
    setActivePinia(pinia)
    vi.clearAllMocks()
    routeParams.id = '5'
    vi.mocked(apiService.getAudiobook)
      .mockReset()
      .mockResolvedValue(undefined as never)
    vi.mocked(apiService.previewLibraryPath).mockReset().mockResolvedValue({
      fullPath: '/library/Preview',
      relativePath: 'Preview',
      root: '/library',
    })
  })

  it('does not display an obsolete folder preview while refreshed metadata is being rendered', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    const initial = { id: 5, title: 'Initial details', files: [] }
    store.audiobooks = [initial] as unknown as typeof store.audiobooks
    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await flushPromises()
    expect(wrapper.get('.file-path').text()).toBe('/library/Preview')

    type Preview = Awaited<ReturnType<typeof apiService.previewLibraryPath>>
    let resolvePreview!: (preview: Preview) => void
    vi.mocked(apiService.previewLibraryPath).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve
        }),
    )
    vi.mocked(apiService.getAudiobook).mockResolvedValueOnce({
      ...initial,
      title: 'Refreshed details',
    } as Awaited<ReturnType<typeof apiService.getAudiobook>>)
    const scans = useScanNotificationsStore()
    scans.registerManualScan('preview-refresh', 5)
    scans.applyUpdate({ jobId: 'preview-refresh', audiobookId: 5, status: 'Completed' })
    await flushPromises()
    expect(wrapper.text()).toContain('Refreshed details')
    expect(wrapper.find('.file-path').exists()).toBe(false)

    resolvePreview({
      fullPath: '/library/Refreshed details',
      relativePath: 'Refreshed details',
      root: '/library',
    })
    await flushPromises()
    expect(wrapper.get('.file-path').text()).toBe('/library/Refreshed details')
    wrapper.unmount()
  })

  it('does not request previews for display-only edits or equivalent replacements', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [
      { id: 5, title: 'Stable naming', files: [] },
    ] as unknown as typeof store.audiobooks
    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await flushPromises()
    const requests = vi.mocked(apiService.previewLibraryPath).mock.calls.length
    store.audiobooks = [
      { ...store.audiobooks[0]!, description: 'Edited', tags: ['tag'], imageUrl: '/cover.jpg' },
    ]
    await flushPromises()
    store.audiobooks = [{ ...store.audiobooks[0]! }]
    await flushPromises()
    expect(apiService.previewLibraryPath).toHaveBeenCalledTimes(requests)
    expect(wrapper.get('.file-path').text()).toBe('/library/Preview')
    wrapper.unmount()
  })

  it.each([
    'title',
    'subtitle',
    'publishYear',
    'series',
    'seriesNumber',
    'publisher',
    'language',
    'edition',
    'asin',
  ] as const)('refreshes the preview when %s changes', async (field) => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [{ id: 5, title: 'Book', files: [] }] as unknown as typeof store.audiobooks
    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await flushPromises()
    const requests = vi.mocked(apiService.previewLibraryPath).mock.calls.length
    store.audiobooks = [{ ...store.audiobooks[0]!, [field]: 'Changed' }]
    await flushPromises()
    expect(apiService.previewLibraryPath).toHaveBeenCalledTimes(requests + 1)
    expect(vi.mocked(apiService.previewLibraryPath).mock.lastCall?.[0][field]).toBe('Changed')
    wrapper.unmount()
  })

  it('tracks author, narrator and primary-series inputs and invalidates pending work on unmount', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [{ id: 5, title: 'Book', files: [] }] as unknown as typeof store.audiobooks
    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await flushPromises()
    const requests = vi.mocked(apiService.previewLibraryPath).mock.calls.length
    store.audiobooks = [
      {
        ...store.audiobooks[0]!,
        authors: ['Author'],
        narrators: ['Narrator'],
        seriesMemberships: [
          { seriesName: 'Primary series', seriesNumber: '2', isPrimary: true, sortOrder: 0 },
        ],
      },
    ]
    await flushPromises()
    expect(apiService.previewLibraryPath).toHaveBeenCalledTimes(requests + 1)
    expect(vi.mocked(apiService.previewLibraryPath).mock.lastCall?.[0]).toMatchObject({
      authors: ['Author'],
      narrators: ['Narrator'],
      seriesMemberships: [{ seriesName: 'Primary series' }],
    })
    type Preview = Awaited<ReturnType<typeof apiService.previewLibraryPath>>
    let resolvePending!: (value: Preview) => void
    vi.mocked(apiService.previewLibraryPath).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve
        }),
    )
    store.audiobooks = [{ ...store.audiobooks[0]!, title: 'Pending unmount' }]
    await flushPromises()
    wrapper.unmount()
    resolvePending({ fullPath: '/late', relativePath: 'late' })
    await flushPromises()
    expect(wrapper.exists()).toBe(false)
  })

  it('ignores late errors and responses after root and BasePath changes', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [{ id: 5, title: 'Book', files: [] }] as unknown as typeof store.audiobooks
    type Preview = Awaited<ReturnType<typeof apiService.previewLibraryPath>>
    let rejectOld!: (error: Error) => void
    vi.mocked(apiService.previewLibraryPath).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectOld = reject
        }),
    )
    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await flushPromises()
    const roots = useRootFoldersStore()
    roots.folders = [{ id: 1, name: 'New root', path: '/new', isDefault: true }]
    await flushPromises()
    expect(vi.mocked(apiService.previewLibraryPath).mock.lastCall?.[1]).toBe('/new')
    rejectOld(new Error('obsolete'))
    await flushPromises()
    expect(wrapper.get('.file-path').text()).toBe('/library/Preview')
    let resolvePending!: (value: Preview) => void
    vi.mocked(apiService.previewLibraryPath).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve
        }),
    )
    store.audiobooks = [{ ...store.audiobooks[0]!, title: 'Pending' }]
    await flushPromises()
    expect(wrapper.find('.file-path').exists()).toBe(false)
    store.audiobooks = [{ ...store.audiobooks[0]!, basePath: '/stored' }]
    await flushPromises()
    resolvePending({ fullPath: '/obsolete', relativePath: 'obsolete' })
    await flushPromises()
    expect(wrapper.get('.file-path').text()).toBe('/stored')
    wrapper.unmount()
  })

  it('calls ensureImageCached for the audiobook cover on load', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const imagePath = `${API_BASE_PATH}/images/ASIN000005`
    const store = useLibraryStore()
    store.audiobooks = [
      { id: 5, title: 'Detail Book', imageUrl: imagePath, files: [] },
    ] as unknown as ReturnType<typeof useLibraryStore>['audiobooks']

    store.fetchLibrary = vi.fn(async () => undefined)

    mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await new Promise((r) => setTimeout(r, 10))

    expect(ensureImageCached).toHaveBeenCalled()
    const ensureImageCachedMock = ensureImageCached as unknown as {
      mock: { calls: Array<[string]> }
    }
    expect(ensureImageCachedMock.mock.calls[0]?.[0]).toBe(imagePath)
  })

  it('navigates to the author, narrator, publisher, series, and genre collections when their tags are clicked', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 5,
        title: 'Detail Book',
        authors: ['Brandon Sanderson'],
        narrators: ['Michael Kramer'],
        publisher: 'Tor Audio',
        series: 'Mistborn',
        genres: ['Fantasy'],
        files: [],
      },
    ] as unknown as ReturnType<typeof useLibraryStore>['audiobooks']

    store.fetchLibrary = vi.fn(async () => undefined)

    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await new Promise((r) => setTimeout(r, 10))

    const authorTag = wrapper
      .findAll('.detail-link-tag')
      .find((tag) => tag.text().includes('Brandon Sanderson'))
    const narratorTag = wrapper
      .findAll('.detail-link-tag')
      .find((tag) => tag.text().includes('Michael Kramer'))
    const publisherTag = wrapper
      .findAll('.detail-link-tag')
      .find((tag) => tag.text().includes('Tor Audio'))
    const seriesTag = wrapper
      .findAll('.detail-link-tag')
      .find((tag) => tag.text().includes('Mistborn'))
    const genreTag = wrapper
      .findAll('.detail-link-tag')
      .find((tag) => tag.text().includes('Fantasy'))

    expect(authorTag).toBeTruthy()
    expect(narratorTag).toBeTruthy()
    expect(publisherTag).toBeTruthy()
    expect(seriesTag).toBeTruthy()
    expect(genreTag).toBeTruthy()

    await authorTag!.trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith('/collection/author/Brandon%20Sanderson')

    await narratorTag!.trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith('/collection/narrator/Michael%20Kramer')

    await publisherTag!.trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith('/collection/publisher/Tor%20Audio')

    await seriesTag!.trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith('/collection/series/Mistborn')

    await genreTag!.trigger('click')

    expect(routerPushMock).toHaveBeenCalledWith('/collection/genre/Fantasy')
  })

  it('opens the edit metadata modal from the detail view action', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 5,
        title: 'Detail Book',
        authors: ['Author One'],
        files: [],
      },
    ] as unknown as ReturnType<typeof useLibraryStore>['audiobooks']

    store.fetchLibrary = vi.fn(async () => undefined)

    const wrapper = mount(AudiobookDetailViewCmp, {
      global: {
        plugins: [pinia],
        stubs: {
          EditAudiobookModal: {
            name: 'EditAudiobookModal',
            props: ['isOpen'],
            template: '<div class="edit-audiobook-modal-stub" :data-open="String(isOpen)" />',
          },
        },
      },
    })
    await new Promise((r) => setTimeout(r, 10))

    const editButton = wrapper.find('button[aria-label="Edit Metadata"]')
    expect(editButton.exists()).toBe(true)

    await editButton.trigger('click')
    await new Promise((r) => setTimeout(r, 0))

    expect(wrapper.find('.edit-audiobook-modal-stub').attributes('data-open')).toBe('true')
  })

  it('updates the Files tab scan status from the shared scan state', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    const scanNotificationsStore = useScanNotificationsStore()
    store.audiobooks = [{ id: 5, title: 'Detail Book', files: [] }] as unknown as ReturnType<
      typeof useLibraryStore
    >['audiobooks']
    store.fetchLibrary = vi.fn(async () => undefined)

    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await new Promise((r) => setTimeout(r, 10))

    const filesTab = wrapper.findAll('.tab').find((tab) => tab.text().includes('Files'))
    expect(filesTab).toBeTruthy()
    await filesTab!.trigger('click')

    scanNotificationsStore.applyUpdate({
      jobId: 'internal-scan-5',
      audiobookId: 5,
      status: 'Processing',
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.scan-job-status').exists()).toBe(false)

    scanNotificationsStore.registerManualScan('scan-job-5', 5)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.scan-job-status').text()).toContain('scan-job-5')
    expect(wrapper.find('.scan-job-status').text()).toContain('Queued')

    scanNotificationsStore.applyUpdate({
      jobId: 'scan-job-5',
      audiobookId: 5,
      status: 'Completed',
      found: 2,
      created: 1,
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.scan-job-status').text()).toContain('Completed')
    expect(wrapper.find('.scan-job-status').text()).not.toContain('Queued / Processing')

    scanNotificationsStore.clearFinished()
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.scan-job-status').exists()).toBe(false)
  })

  it('shows the newest visible manual scan for the audiobook', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    const scanNotificationsStore = useScanNotificationsStore()
    store.audiobooks = [{ id: 5, title: 'Detail Book', files: [] }] as unknown as ReturnType<
      typeof useLibraryStore
    >['audiobooks']
    store.fetchLibrary = vi.fn(async () => undefined)

    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await new Promise((r) => setTimeout(r, 10))

    const filesTab = wrapper.findAll('.tab').find((tab) => tab.text().includes('Files'))
    await filesTab!.trigger('click')

    scanNotificationsStore.registerManualScan('older-scan', 5)
    scanNotificationsStore.applyUpdate({
      jobId: 'older-scan',
      audiobookId: 5,
      status: 'Completed',
    })
    await new Promise((resolve) => setTimeout(resolve, 2))
    scanNotificationsStore.registerManualScan('newer-scan', 5)
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.scan-job-status').text()).toContain('newer-scan')
    expect(wrapper.find('.scan-job-status').text()).toContain('Queued')
    expect(wrapper.find('.scan-job-status').text()).not.toContain('older-scan')
  })

  it('registers an accepted Scan Folder job for global notification progress', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    useFilesystemReadinessStore().readiness = {
      isReady: true,
      status: 'ready',
      databaseConnected: true,
      migrationsCurrent: true,
      errorCode: null,
      filesystemReady: true,
      filesystemStatus: 'Ready',
      filesystemPhase: null,
      filesystemErrorCode: null,
      filesystemErrorMessage: null,
    }
    const store = useLibraryStore()
    const scanNotificationsStore = useScanNotificationsStore()
    store.audiobooks = [{ id: 5, title: 'Detail Book', files: [] }] as unknown as ReturnType<
      typeof useLibraryStore
    >['audiobooks']
    store.fetchLibrary = vi.fn(async () => undefined)
    vi.mocked(apiService.scanAudiobook).mockResolvedValue({
      message: 'Scan enqueued',
      found: 0,
      created: 0,
      jobId: 'scan-job-5',
    })

    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await new Promise((r) => setTimeout(r, 10))

    const scanButton = wrapper.find('button[aria-label="Scan Folder"]')
    expect(scanButton.exists()).toBe(true)
    await scanButton.trigger('click')
    await new Promise((r) => setTimeout(r, 0))

    expect(apiService.scanAudiobook).toHaveBeenCalledWith(5)
    expect(scanNotificationsStore.jobs).toHaveLength(1)
    expect(scanNotificationsStore.jobs[0]).toMatchObject({
      jobId: 'scan-job-5',
      audiobookId: 5,
      status: 'Queued',
      visible: true,
    })
  })

  it('keeps the newest audiobook detail response when terminal scans overlap', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    const initial = { id: 5, title: 'Initial details', files: [] }
    store.audiobooks = [initial] as unknown as typeof store.audiobooks
    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await flushPromises()
    type Detail = Awaited<ReturnType<typeof apiService.getAudiobook>>
    let resolveOlder!: (book: Detail) => void
    let resolveNewer!: (book: Detail) => void
    vi.mocked(apiService.getAudiobook)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlder = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNewer = resolve
          }),
      )
    const scans = useScanNotificationsStore()
    scans.registerManualScan('older-detail', 5)
    scans.applyUpdate({ jobId: 'older-detail', audiobookId: 5, status: 'Completed' })
    await flushPromises()
    scans.registerManualScan('newer-detail', 5)
    scans.applyUpdate({ jobId: 'newer-detail', audiobookId: 5, status: 'Completed' })
    await flushPromises()

    resolveNewer({
      ...initial,
      title: 'Newest details',
      files: [{ id: 12, path: 'new.m4b' }],
    } as Detail)
    await flushPromises()
    resolveOlder({
      ...initial,
      title: 'Obsolete details',
      files: [{ id: 11, path: 'old.m4b' }],
    } as Detail)
    await flushPromises()

    expect(wrapper.text()).toContain('Newest details')
    expect(wrapper.text()).not.toContain('Obsolete details')
    const detail = (wrapper.vm as unknown as { audiobook: Detail }).audiobook
    expect(detail?.files?.map((file) => file.id)).toEqual([12])
    wrapper.unmount()
  })

  it.each(['route', 'unmount'] as const)(
    'ignores a pending scan detail response after %s invalidates the view',
    async (invalidate) => {
      const pinia = createPinia()
      setActivePinia(pinia)
      const store = useLibraryStore()
      const initial = { id: 5, title: 'Initial details', files: [] }
      store.audiobooks = [initial] as unknown as typeof store.audiobooks
      const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
      await flushPromises()
      type Detail = Awaited<ReturnType<typeof apiService.getAudiobook>>
      let resolveDetail!: (book: Detail) => void
      vi.mocked(apiService.getAudiobook).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveDetail = resolve
          }),
      )
      const scans = useScanNotificationsStore()
      scans.registerManualScan('obsolete-view', 5)
      scans.applyUpdate({ jobId: 'obsolete-view', audiobookId: 5, status: 'Completed' })
      await flushPromises()
      const missingFileCalls = vi.mocked(apiService.getWeakStorageMissingFiles).mock.calls.length
      const view = wrapper.vm as unknown as { audiobook: Detail }
      if (invalidate === 'route') routeParams.id = '6'
      else wrapper.unmount()

      resolveDetail({ ...initial, title: 'Obsolete details' } as Detail)
      await flushPromises()

      expect(view.audiobook?.title).toBe('Initial details')
      expect(apiService.getWeakStorageMissingFiles).toHaveBeenCalledTimes(missingFileCalls)
      if (invalidate === 'route') wrapper.unmount()
    },
  )

  it('keeps the newest weak-storage missing-file response when refreshes overlap', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [{ id: 5, title: 'Detail Book', files: [] }] as unknown as ReturnType<
      typeof useLibraryStore
    >['audiobooks']
    store.fetchLibrary = vi.fn(async () => undefined)
    vi.mocked(apiService.getWeakStorageMissingFiles).mockResolvedValueOnce({ items: [] })

    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await new Promise((resolve) => setTimeout(resolve, 10))

    const scanNotificationsStore = useScanNotificationsStore()

    let resolveOlder!: (value: {
      scanToken: string
      items: Array<{ id: string; audiobookFileId: number; path: string }>
    }) => void
    let resolveNewer!: typeof resolveOlder
    const older = new Promise<Parameters<typeof resolveOlder>[0]>((resolve) => {
      resolveOlder = resolve
    })
    const newer = new Promise<Parameters<typeof resolveNewer>[0]>((resolve) => {
      resolveNewer = resolve
    })
    vi.mocked(apiService.getWeakStorageMissingFiles)
      .mockImplementationOnce(() => older)
      .mockImplementationOnce(() => newer)

    scanNotificationsStore.registerManualScan('older-scan', 5)
    scanNotificationsStore.applyUpdate({
      jobId: 'older-scan',
      audiobookId: 5,
      status: 'Completed',
    })
    await new Promise((resolve) => setTimeout(resolve, 2))
    scanNotificationsStore.registerManualScan('newer-scan', 5)
    scanNotificationsStore.applyUpdate({
      jobId: 'newer-scan',
      audiobookId: 5,
      status: 'Completed',
    })

    resolveNewer({
      scanToken: 'new-token',
      items: [{ id: 'new', audiobookFileId: 12, path: 'newer.m4b' }],
    })
    await Promise.resolve()
    resolveOlder({
      scanToken: 'old-token',
      items: [{ id: 'old', audiobookFileId: 11, path: 'older.m4b' }],
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const filesTab = wrapper.findAll('.tab').find((tab) => tab.text().includes('Files'))
    await filesTab!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.weak-storage-missing-files').text()).toContain('newer.m4b')
    expect(wrapper.find('.weak-storage-missing-files').text()).not.toContain('older.m4b')
  })

  it('disables Scan Folder while library filesystem initialization is incomplete', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [{ id: 5, title: 'Detail Book', files: [] }] as unknown as ReturnType<
      typeof useLibraryStore
    >['audiobooks']
    store.fetchLibrary = vi.fn(async () => undefined)
    useFilesystemReadinessStore().readiness = {
      isReady: true,
      status: 'ready',
      databaseConnected: true,
      migrationsCurrent: true,
      errorCode: null,
      filesystemReady: false,
      filesystemStatus: 'Running',
      filesystemPhase: 'AudiobookFileIdentities',
      filesystemErrorCode: null,
      filesystemErrorMessage: null,
    }

    const wrapper = mount(AudiobookDetailViewCmp, { global: { plugins: [pinia] } })
    await new Promise((resolve) => setTimeout(resolve, 10))

    const scanButton = wrapper.get('button[aria-label="Scan Folder"]')
    expect(scanButton.attributes('disabled')).toBeDefined()
    expect(scanButton.attributes('title')).toContain('filesystem initialization')
    await scanButton.trigger('click')
    expect(apiService.scanAudiobook).not.toHaveBeenCalled()
  })

  it('opens Organize from Repair at once, the book refreshed quietly behind it', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryStore()
    store.audiobooks = [{ id: 5, title: 'Detail Book', files: [] }] as unknown as ReturnType<
      typeof useLibraryStore
    >['audiobooks']
    store.fetchLibrary = vi.fn(async () => undefined)
    const wrapper = mount(AudiobookDetailViewCmp, {
      global: { plugins: [pinia], stubs: ['RepairBooksModal', 'RenamePreviewModal'] },
    })
    await new Promise((r) => setTimeout(r, 10))
    // The book's reload held
    let endReload!: (book: unknown) => void
    vi.mocked(apiService.getAudiobook).mockImplementation(
      () => new Promise((resolve) => (endReload = resolve)) as never,
    )

    wrapper.findComponent({ name: 'RepairBooksModal' }).vm.$emit('organize', [5])
    await flushPromises()

    expect(wrapper.findComponent({ name: 'RenamePreviewModal' }).props('visible')).toBe(true)
    // The page keeps showing the book, without its loading state, under the dialog
    expect(wrapper.find('.audiobook-detail').exists()).toBe(true)
    expect(wrapper.find('.loading-container').exists()).toBe(false)
    endReload({ id: 5, title: 'Detail Book (repaired)', files: [] })
    await flushPromises()
    expect(wrapper.text()).toContain('Detail Book (repaired)')
  })

  it('renders a single element root inside <Transition name="page-fade"> without Vue transition warnings', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      let resolveBook!: (book: unknown) => void
      vi.mocked(apiService.getAudiobook).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBook = resolve
          }) as never,
      )

      const Host = defineComponent({
        components: { Transition, AudiobookDetailViewCmp },
        props: {
          showDetail: { type: Boolean, default: false },
        },
        template: `
          <Transition name="page-fade">
            <AudiobookDetailViewCmp v-if="showDetail" />
            <div v-else class="other-view">Library</div>
          </Transition>
        `,
      })

      const wrapper = mount(Host, {
        props: { showDetail: false },
        global: {
          plugins: [pinia],
          stubs: {
            transition: false,
            EditAudiobookModal: true,
            ManualSearchModal: true,
            RenamePreviewModal: true,
            RepairBooksModal: true,
          },
        },
      })

      await wrapper.setProps({ showDetail: true })
      await wrapper.vm.$nextTick()

      // Loading state rendered inside Transition
      expect(wrapper.find('.loading-container').exists()).toBe(true)
      const detailCmp = wrapper.findComponent(AudiobookDetailViewCmp)
      expect(detailCmp.element.nodeType).toBe(Node.ELEMENT_NODE)

      // Loaded state rendered inside Transition
      resolveBook({ id: 5, title: 'Transition Book', files: [] })
      await flushPromises()
      expect(wrapper.find('.audiobook-detail').exists()).toBe(true)
      expect(detailCmp.element.nodeType).toBe(Node.ELEMENT_NODE)

      // Error state rendered inside Transition
      vi.mocked(apiService.getAudiobook).mockResolvedValueOnce(undefined as never)
      await wrapper.setProps({ showDetail: false })
      await wrapper.vm.$nextTick()
      await wrapper.setProps({ showDetail: true })
      await flushPromises()
      expect(wrapper.find('.error-container').exists()).toBe(true)
      expect(wrapper.findComponent(AudiobookDetailViewCmp).element.nodeType).toBe(Node.ELEMENT_NODE)

      const transitionWarnings = warnSpy.mock.calls
        .map((args) => args.map(String).join(' '))
        .filter(
          (msg) => msg.includes('non-element root node') || msg.includes('cannot be animated'),
        )
      expect(transitionWarnings).toEqual([])

      wrapper.unmount()
    } finally {
      warnSpy.mockRestore()
    }
  })
})
