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
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import {
  deleteOperationsMock,
  moveJobsMock,
  scanJobStatusMock,
  scanJobsMock,
  scanSignalRMock,
} from './support/appActivityBadgeMocks'

const mocked = vi.hoisted(() => () => import('./support/appActivityBadgeMocks'))
vi.mock('@/stores/libraryImport', async () => (await mocked()).libraryImportModule())
vi.mock('@/stores/scanJobs', async () => (await mocked()).scanJobsModule())
vi.mock('@/stores/rootFolders', async () => (await mocked()).rootFoldersModule())
vi.mock('@/services/jobEvents/jobEventIdentity', async () => (await mocked()).identityModule())
vi.mock('@/stores/moveJobs', async () => (await mocked()).moveJobsModule())
vi.mock('@/stores/libraryDeleteOperations', async () => (await mocked()).deleteOperationsModule())
vi.mock('@/stores/downloads', async () => (await mocked()).downloadsModule())
vi.mock('@/stores/auth', async () => (await mocked()).authModule())
vi.mock('@/services/signalr', async () => (await mocked()).signalrModule())
vi.mock('@/services/api', async () => (await mocked()).apiModule())
vi.mock('@/router', async () => (await mocked()).routerModule())

// Background jobs are under the cog; the bell keeps downloads and messages
const JOBS_BUTTON = '[data-testid="jobs-menu"] .nav-btn'
const JOBS_LIST = '[data-testid="jobs-menu"] .notification-dropdown'
const BELL_BUTTON = '[data-testid="notifications-menu"] .nav-btn'
const BELL_LIST = '[data-testid="notifications-menu"] .notification-dropdown'

describe('App.vue activity badge', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    // reset mocks between tests
    vi.resetModules()
    moveJobsMock.trackedJobs.length = 0
    deleteOperationsMock.operations.length = 0
    deleteOperationsMock.dismiss.mockReset()
    deleteOperationsMock.clearFinished.mockReset()
    scanSignalRMock.callback = null
    scanJobStatusMock.mockReset()
    scanJobStatusMock.mockImplementation(async (jobId: string) => ({
      id: jobId,
      audiobookId: 42,
      status: 'Queued',
      enqueuedAt: '2026-08-08T12:00:00Z',
      canRequeue: true,
    }))
    if (scanJobsMock.store) {
      scanJobsMock.store.jobs = []
      scanJobsMock.store.startSyncing.mockClear()
    }
    setActivePinia(createPinia())
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.clearAllMocks()
  })

  // Ensure localStorage APIs exist in the test environment for App.vue session debug helpers
  if (typeof (globalThis as unknown as { localStorage?: unknown }).localStorage === 'undefined') {
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        _store: {} as Record<string, string>,
        getItem(key: string) {
          return this._store[key] ?? null
        },
        setItem(key: string, value: string) {
          this._store[key] = value + ''
        },
        removeItem(key: string) {
          delete this._store[key]
        },
      },
      configurable: true,
    })
  }
  it('counts every notification the bell lists, opened or not', async () => {
    deleteOperationsMock.operations.push({
      id: 'delete-single-3',
      kind: 'single',
      title: 'Slow Delete',
      audiobookId: 42,
      status: 'deleting',
      progress: 0,
      total: 1,
      processed: 0,
      deleted: 0,
      failed: 0,
      startedAt: '2026-08-08T12:00:00Z',
    })
    const { wrapper: bellWrapper } = await mountAppWithDeletes()
    const badge = () => bellWrapper.find(`${BELL_BUTTON} .notification-badge`)

    expect(badge().text()).toBe('1')
    await bellWrapper.find(BELL_BUTTON).trigger('click')
    expect(bellWrapper.find(BELL_LIST).exists()).toBe(false)
    expect(badge().text()).toBe('1')
  })

  // A delete is shown under the bell, as on canary, not listed as a job
  it('shows library delete progress under the bell, out of the jobs menu', async () => {
    deleteOperationsMock.operations.push({
      id: 'delete-bulk-1',
      kind: 'bulk',
      title: 'Deleting 4 audiobooks',
      status: 'deleting',
      progress: 50,
      total: 4,
      processed: 2,
      deleted: 2,
      failed: 0,
      currentTitle: 'Second Book',
      startedAt: '2026-08-08T12:00:00Z',
    })

    const { default: AppComponent } = await import('@/App.vue')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [createPinia(), router],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))

    await wrapper.find(BELL_BUTTON).trigger('click')
    const bell = wrapper.find(BELL_LIST)
    expect(bell.text()).toContain('Deleting 4 audiobooks')
    expect(bell.text()).toContain('2/4 · Second Book')
    expect(bell.text()).toContain('50%')

    await wrapper.find(JOBS_BUTTON).trigger('click')
    expect(wrapper.find(JOBS_LIST).text()).not.toContain('Deleting')
  })

  it('shows a single delete as indeterminate progress without a fake percentage', async () => {
    deleteOperationsMock.operations.push({
      id: 'delete-single-1',
      kind: 'single',
      title: 'Slow Delete',
      audiobookId: 42,
      status: 'deleting',
      progress: 35,
      total: 1,
      processed: 0,
      deleted: 0,
      failed: 0,
      startedAt: '2026-08-08T12:00:00Z',
    })
    const { wrapper: bellWrapper } = await mountAppWithDeletes()

    const bell = bellWrapper.find(BELL_LIST)
    expect(bell.text()).toContain('Deleting Slow Delete')
    expect(bell.text()).toContain('Removing audiobook from library')
    expect(bell.text()).not.toContain('35%')
    expect(bell.find('.progress-fill').classes()).toContain('indeterminate')
  })

  it('says how a failed or incomplete delete ended, and lets it be dismissed or cleared', async () => {
    deleteOperationsMock.operations.push(
      {
        id: 'delete-single-2',
        kind: 'single',
        title: 'Locked Book',
        audiobookId: 7,
        status: 'failed',
        progress: 100,
        total: 1,
        processed: 1,
        deleted: 0,
        failed: 1,
        error: 'Access denied',
        startedAt: '2026-08-08T12:00:00Z',
      },
      {
        id: 'delete-bulk-2',
        kind: 'bulk',
        title: 'Deleting 3 audiobooks',
        status: 'failed',
        progress: 100,
        total: 3,
        processed: 3,
        deleted: 2,
        failed: 1,
        startedAt: '2026-08-08T12:01:00Z',
      },
    )
    const { wrapper: bellWrapper } = await mountAppWithDeletes()

    const bell = bellWrapper.find(BELL_LIST)
    expect(bell.text()).toContain('Delete failed: Locked Book')
    expect(bell.text()).toContain('Access denied')
    expect(bell.text()).toContain('Delete incomplete: 2/3 audiobooks')
    expect(bell.text()).toContain('2/3 deleted · 1 failed')

    await bellWrapper
      .findAll(`${BELL_LIST} .notification-item`)
      .find((menuItem) => menuItem.text().includes('Locked Book'))!
      .find('.dismiss-btn')
      .trigger('click')
    expect(deleteOperationsMock.dismiss).toHaveBeenCalledWith('delete-single-2')

    await bellWrapper.find(`${BELL_LIST} .clear-btn`).trigger('click')
    expect(deleteOperationsMock.clearFinished).toHaveBeenCalled()
  })

  async function mountAppWithDeletes() {
    const { default: AppComponent } = await import('@/App.vue')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})
    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [createPinia(), router],
      },
    })
    await flushPromises()
    await wrapper.find(BELL_BUTTON).trigger('click')
    return { wrapper }
  }

  it('counts active downloads correctly even when statuses are lowercase', async () => {
    // replace the downloads mock with one that returns a lowercased status
    const active = ref([
      {
        id: 'dl-1',
        status: 'downloading',
        downloadClientId: 'DDL',
        startedAt: new Date().toISOString(),
      },
    ])

    vi.doMock('@/stores/downloads', () => ({
      useDownloadsStore: () => ({
        activeDownloads: computed(() => active.value),
        loadDownloads: vi.fn(async () => undefined),
      }),
    }))

    // remock API queue to be empty
    vi.doMock('@/services/api', () => ({
      apiService: {
        getQueue: async () => [],
        getServiceHealth: async () => ({ version: '0.0.0' }),
        getBootstrapConfig: async () => ({ authenticationRequired: false }),
        getStartupConfig: async () => ({ authenticationRequired: false }),
        getLibrary: async () => [],
      },
    }))

    // Import App again after changing mocks
    const { default: AppComponent } = await import('@/App.vue')

    // Ensure a router exists so useRoute() injections succeed
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [createPinia(), router],
      },
    })

    // Wait a tick for computed properties in mounted hook
    // Allow async onMounted tasks (SignalR/connect, api fetches) to settle
    await new Promise((r) => setTimeout(r, 20))

    const vm = wrapper.vm as unknown as { activityCount: number }
    // The badge should reflect the single active DDL download
    expect(vm.activityCount).toBe(1)
  })

  it('counts DDL downloads regardless of downloadClientId casing', async () => {
    // downloads list contains a DDL downloadClientId in lowercase
    const active = ref([
      {
        id: 'dl-2',
        status: 'Downloading',
        downloadClientId: 'ddl',
        startedAt: new Date().toISOString(),
      },
    ])

    vi.doMock('@/stores/downloads', () => ({
      useDownloadsStore: () => ({
        activeDownloads: computed(() => active.value),
        loadDownloads: vi.fn(async () => undefined),
      }),
    }))

    vi.doMock('@/services/api', () => ({
      apiService: {
        getQueue: async () => [],
        getServiceHealth: async () => ({ version: '0.0.0' }),
        getBootstrapConfig: async () => ({ authenticationRequired: false }),
        getStartupConfig: async () => ({ authenticationRequired: false }),
        getLibrary: async () => [],
      },
    }))

    const { default: AppComponent } = await import('@/App.vue')

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [createPinia(), router],
      },
    })

    // Allow async onMounted tasks to settle
    await new Promise((r) => setTimeout(r, 20))

    const vm = wrapper.vm as unknown as { activityCount: number }
    expect(vm.activityCount).toBe(1)
  })

  it('prefers queue count when there are no downloads', async () => {
    // downloads empty
    const active = ref([])

    // Mock API and SignalR so both the initial fetch and the real-time push contain the two queue items
    vi.doMock('@/services/api', () => ({
      apiService: {
        getQueue: async () => [
          { id: 'q1', status: 'queued' },
          { id: 'q2', status: 'queued' },
        ],
        getServiceHealth: async () => ({ version: '0.0.0' }),
        getBootstrapConfig: async () => ({ authenticationRequired: false }),
        getStartupConfig: async () => ({ authenticationRequired: false }),
        getLibrary: async () => [],
      },
    }))
    // Also mock SignalR to push the same items
    vi.doMock('@/services/signalr', () => ({
      signalRService: {
        connect: vi.fn(async () => undefined),
        onConnected: vi.fn(() => () => undefined),
        onQueueUpdate: (cb: (items: unknown[]) => void) => {
          cb([
            { id: 'q1', status: 'queued' },
            { id: 'q2', status: 'queued' },
          ])
          return () => undefined
        },
        onFilesRemoved: vi.fn(() => () => undefined),
        onScanJobUpdate: vi.fn(() => () => undefined),
        onToast: vi.fn(() => () => undefined),
        onDownloadUpdate: vi.fn(() => () => undefined),
        onDownloadsList: vi.fn(() => () => undefined),
        onNotification: vi.fn(() => () => undefined),
      },
    }))

    vi.doMock('@/stores/downloads', () => ({
      useDownloadsStore: () => ({
        activeDownloads: computed(() => active.value),
        loadDownloads: vi.fn(async () => undefined),
      }),
    }))

    const { default: AppComponent } = await import('@/App.vue')
    // Ensure a router exists so useRoute() injections succeed
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [createPinia(), router],
      },
    })

    // Allow async onMounted tasks (SignalR/connect, api fetches) to settle
    await new Promise((r) => setTimeout(r, 20))

    const vm = wrapper.vm as unknown as { activityCount: number }
    // With zero active downloads and two queue items, activityCount should reflect the queue
    expect(vm.activityCount).toBe(2)
  })
})
