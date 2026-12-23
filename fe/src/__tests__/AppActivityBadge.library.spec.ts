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
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import { scanJobFixture } from './support/scanJobFixture'
import {
  apiModule,
  deleteOperationsMock,
  moveJobsMock,
  notificationSignalRMock,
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
  it('derives wantedCount from the hydrated library store without polling timers', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval')

    vi.doMock('@/services/api', () => ({
      apiService: {
        getQueue: async () => [],
        getServiceHealth: async () => ({ version: '0.0.0' }),
        getBootstrapConfig: async () => ({ authenticationRequired: false }),
        getStartupConfig: async () => ({ authenticationRequired: false }),
        getLibrary: async () => [
          { id: 1, title: 'Wanted Book', wanted: true },
          { id: 2, title: 'Present Book', wanted: false },
        ],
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

    await new Promise((r) => setTimeout(r, 20))

    const vm = wrapper.vm as unknown as { wantedCount: number }
    expect(vm.wantedCount).toBe(1)
    expect(setIntervalSpy).not.toHaveBeenCalled()

    setIntervalSpy.mockRestore()
  })

  it('retries library sync on SignalR reconnect even when the initial hydrate fails', async () => {
    const getLibrary = vi
      .fn()
      .mockRejectedValueOnce(new Error('initial load failed'))
      .mockResolvedValueOnce([{ id: 1, title: 'Recovered Book', wanted: true }])
    const connectedCallbacks: Array<() => void> = []

    vi.doMock('@/services/api', () => ({
      apiService: {
        getQueue: async () => [],
        getServiceHealth: async () => ({ version: '0.0.0' }),
        getBootstrapConfig: async () => ({ authenticationRequired: false }),
        getStartupConfig: async () => ({ authenticationRequired: false }),
        getLibrary,
      },
    }))

    vi.doMock('@/services/signalr', () => ({
      signalRService: {
        connect: vi.fn(async () => undefined),
        onConnected: vi.fn((cb: () => void) => {
          connectedCallbacks.push(cb)
          return () => undefined
        }),
        onQueueUpdate: vi.fn(() => () => undefined),
        onFilesRemoved: vi.fn(() => () => undefined),
        onScanJobUpdate: vi.fn(() => () => undefined),
        onToast: vi.fn(() => () => undefined),
        onDownloadUpdate: vi.fn(() => () => undefined),
        onDownloadsList: vi.fn(() => () => undefined),
        onNotification: vi.fn(() => () => undefined),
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

    await new Promise((r) => setTimeout(r, 20))

    expect(getLibrary).toHaveBeenCalledTimes(1)
    expect(connectedCallbacks).toHaveLength(1)

    connectedCallbacks[0]!()
    await new Promise((r) => setTimeout(r, 20))

    const vm = wrapper.vm as unknown as { wantedCount: number }
    expect(getLibrary).toHaveBeenCalledTimes(2)
    expect(vm.wantedCount).toBe(1)
  })

  describe('Library Import scan', () => {
    const scan = (overrides: Record<string, unknown> = {}) => scanJobFixture(overrides)

    async function mountApp(first: Record<string, unknown> | null = null, { open = true } = {}) {
      // The jobs dismissed from the notifications are kept for the session
      sessionStorage.removeItem('listenarr.jobs.notifications.hidden')
      sessionStorage.removeItem('listenarr.jobs.erased')
      await import('@/stores/scanJobs')
      scanJobsMock.store!.jobs = first ? [first] : []
      const { default: AppComponent } = await import('@/App.vue')
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/', name: 'home', component: { template: '<div />' } },
          { path: '/library-import', name: 'library-import', component: { template: '<div />' } },
          { path: '/:pathMatch(.*)*', name: 'other', component: { template: '<div />' } },
        ],
      })
      await router.push('/')
      await router.isReady().catch(() => {})
      wrapper = mount(AppComponent, {
        global: { stubs: ['RouterView'], plugins: [createPinia(), router] },
      })
      await flushPromises()
      if (open) await wrapper.find(JOBS_BUTTON).trigger('click')
      return { wrapper, router }
    }

    function scanItem(w: VueWrapper) {
      return w.find('[data-testid="notification-library-import-scan"]')
    }

    it('shows a running scan with a spinner, and lets its notification be dismissed', async () => {
      const { wrapper: w } = await mountApp(scan())

      const item = scanItem(w)
      expect(item.exists()).toBe(true)
      expect(item.text()).toContain('Scanning Audiobooks A for unmatched files')
      expect(item.find('.notif-icon .ph-spin').exists()).toBe(true)
      expect(item.find('.progress-fill').exists()).toBe(false)
      expect(item.find('.dismiss-btn').exists()).toBe(true)
    })

    it('updates the same notification as the scan ends, and stops the spinner', async () => {
      const { wrapper: w } = await mountApp(scan())
      const store = scanJobsMock.store!

      store.jobs = [scan({ status: 'done', finishedAt: '2026-08-08T10:42:00Z', itemCount: 14 })]
      await w.vm.$nextTick()
      expect(w.findAll('[data-testid="notification-library-import-scan"]')).toHaveLength(1)
      expect(scanItem(w).text()).toContain('Scan of Audiobooks A finished')
      expect(scanItem(w).text()).toContain('14 unmatched books')
      expect(scanItem(w).find('.ph-spin').exists()).toBe(false)
      expect(scanItem(w).find('.dismiss-btn').exists()).toBe(true)

      store.jobs = [scan({ status: 'failed', error: 'The root folder is unavailable' })]
      await w.vm.$nextTick()
      expect(scanItem(w).text()).toContain('Scan of Audiobooks A failed')
      expect(scanItem(w).text()).toContain('The root folder is unavailable')

      store.jobs = [scan({ status: 'canceled', finishedAt: '2026-08-08T10:41:00Z' })]
      await w.vm.$nextTick()
      expect(scanItem(w).text()).toContain('Scan of Audiobooks A canceled')
    })

    it('says "1 unmatched book" for a single result', async () => {
      const { wrapper: w } = await mountApp(scan({ status: 'done', itemCount: 1 }))

      expect(scanItem(w).text()).toContain('1 unmatched book')
      expect(scanItem(w).text()).not.toContain('1 unmatched books')
    })

    it('brings the user back to the folder in Library Import when its name is clicked', async () => {
      const { wrapper: w, router } = await mountApp(scan())

      await scanItem(w).find('a.notif-title').trigger('click')
      await flushPromises()

      expect(router.currentRoute.value.name).toBe('library-import')
      expect(router.currentRoute.value.query).toEqual({ rootFolder: '7' })
      expect(w.find(JOBS_LIST).exists()).toBe(false)
    })

    it('dismisses a notification without touching the job log', async () => {
      const { wrapper: w } = await mountApp(scan({ status: 'done', itemCount: 3 }))

      await scanItem(w).find('.dismiss-btn').trigger('click')

      expect(scanItem(w).exists()).toBe(false)
      expect(scanJobsMock.store!.jobs).toHaveLength(1)
    })

    it('clears the notifications, and notifies again when a running scan ends', async () => {
      const { wrapper: w } = await mountApp(scan({ status: 'running' }))

      await w.find(`${JOBS_LIST} .clear-btn`).trigger('click')
      expect(scanItem(w).exists()).toBe(false)
      // Only hidden: nothing is erased
      expect(scanJobsMock.store!.jobs).toHaveLength(1)

      scanJobsMock.store!.jobs = [scan({ status: 'done', itemCount: 2 })]
      await w.vm.$nextTick()
      expect(scanItem(w).text()).toContain('Scan of Audiobooks A finished')
    })

    it("starts the tab's job events when the app starts, whatever the page", async () => {
      await mountApp()

      expect(scanJobsMock.store!.startSyncing).toHaveBeenCalledOnce()
    })

    it('keeps messages under the bell, and jobs out of it', async () => {
      // Earlier tests replace the signalR mock: this one needs the message callback
      vi.doMock('@/services/signalr', () => ({
        signalRService: {
          connect: vi.fn(async () => undefined),
          onConnected: vi.fn(() => () => undefined),
          onQueueUpdate: vi.fn(() => () => undefined),
          onFilesRemoved: vi.fn(() => () => undefined),
          onScanJobUpdate: vi.fn(() => () => undefined),
          onToast: vi.fn(() => () => undefined),
          onDownloadUpdate: vi.fn(() => () => undefined),
          onDownloadsList: vi.fn(() => () => undefined),
          onNotification: vi.fn((callback) => {
            notificationSignalRMock.callback = callback
            return () => undefined
          }),
        },
      }))
      const { wrapper: w } = await mountApp(scan(), { open: false })
      notificationSignalRMock.callback?.({
        id: 'n1',
        title: 'Import finished',
        message: 'Dune was imported',
        timestamp: '2026-08-08T10:00:00Z',
      })
      await w.vm.$nextTick()

      await w.find(BELL_BUTTON).trigger('click')
      const bell = w.find(BELL_LIST)
      expect(bell.find('.dropdown-header').text()).toContain('Notifications')
      expect(bell.text()).toContain('Import finished')
      expect(bell.text()).not.toContain('Scanning Audiobooks A')
      expect(w.find(JOBS_LIST).exists()).toBe(false)

      await w.find(JOBS_BUTTON).trigger('click')
      expect(w.find(JOBS_LIST).text()).toContain('Scanning Audiobooks A for unmatched files')
      expect(w.find(JOBS_LIST).text()).not.toContain('Import finished')
    })

    it('marks System as the current section on the Jobs page', async () => {
      const { wrapper: w, router } = await mountApp(null, { open: false })

      await router.push('/jobs')
      await flushPromises()

      const systemLink = w.find('.sidebar a.nav-item[href="/system"]')
      expect(systemLink.classes()).toContain('router-link-active')
    })

    it('lists Jobs under System in the sidebar', async () => {
      const { wrapper: w } = await mountApp(null, { open: false })

      const jobsLink = w.find('.sidebar a.nav-subitem[href="/jobs"]')
      expect(jobsLink.exists()).toBe(true)
      expect(jobsLink.text()).toBe('Jobs')
      expect(jobsLink.element.closest('.nav-sub')?.previousElementSibling?.textContent).toContain(
        'System',
      )
    })

    it('counts unread jobs on the cog, apart from the bell', async () => {
      sessionStorage.clear()
      const { wrapper: w } = await mountApp(scan(), { open: false })

      expect(w.find('[data-testid="jobs-menu"] .notification-badge').text()).toBe('1')
      expect(w.find('[data-testid="notifications-menu"] .notification-badge').exists()).toBe(false)

      await w.find(JOBS_BUTTON).trigger('click')
      expect(w.find('[data-testid="jobs-menu"] .notification-badge').exists()).toBe(false)
    })

    it('does not count a scan whose results the server lost, counts a replaced one, and lists the jobs by phase', async () => {
      sessionStorage.clear()
      const { wrapper: w } = await mountApp(null, { open: false })
      scanJobsMock.store!.jobs = [
        scan(),
        // Replaced by a newer scan of the same folder, the server says
        scan({
          jobExternalId: 'scan-old',
          status: 'replaced',
          itemCount: 2,
          finishedAt: '2026-08-08T10:42:00Z',
          startedAt: '2026-08-08T10:00:00Z',
        }),
        // Another folder: the server lost its results (a restart)
        scan({
          jobExternalId: 'scan-lost',
          rootFolderId: 8,
          status: 'expired',
          itemCount: 1,
          finishedAt: '2026-08-08T10:41:00Z',
          startedAt: '2026-08-08T09:00:00Z',
        }),
      ]
      await w.vm.$nextTick()

      // The running scan and the replaced one; not the one whose results were lost
      expect(w.find('[data-testid="jobs-menu"] .notification-badge').text()).toBe('2')

      await w.find(JOBS_BUTTON).trigger('click')
      expect(
        w.findAll('[data-testid="jobs-menu"] .notification-section-header').map((h) => h.text()),
      ).toEqual(['In progress', 'Stale'])
    })

    it('spins the cog while a job runs', async () => {
      const { wrapper: w } = await mountApp(scan(), { open: false })
      expect(w.find('[data-testid="jobs-menu"] .header-menu-icon').classes()).toContain('ph-spin')

      scanJobsMock.store!.jobs = [scan({ status: 'done', itemCount: 2 })]
      await w.vm.$nextTick()
      expect(w.find('[data-testid="jobs-menu"] .header-menu-icon').classes()).not.toContain(
        'ph-spin',
      )
    })

    it('names a folder it does not know as "root folder"', async () => {
      const { wrapper: w } = await mountApp(scan({ rootFolderId: 99 }))

      expect(scanItem(w).text()).toContain('Scanning root folder for unmatched files')
    })

    it("starts the tab's job events when nobody is signed in and the server asks for no sign-in", async () => {
      vi.doMock('@/stores/auth', () => ({
        useAuthStore: () =>
          reactive({
            user: { authenticated: false },
            loadCurrentUser: vi.fn(async () => undefined),
            logout: vi.fn(async () => undefined),
          }),
      }))

      await mountApp()
      vi.doUnmock('@/stores/auth')

      expect(scanJobsMock.store!.startSyncing).toHaveBeenCalledOnce()
    })

    // The page takes "sign-in required" while it cannot read the startup config: nobody signs in on a
    // server that asks for none, so the sync starts once the config says so
    it("starts the tab's job events when the startup config, unreadable at first, says no sign-in is asked", async () => {
      vi.doMock('@/stores/auth', () => ({
        useAuthStore: () =>
          reactive({
            user: { authenticated: false },
            loadCurrentUser: vi.fn(async () => undefined),
            logout: vi.fn(async () => undefined),
          }),
      }))
      // The startup config an earlier test read is kept by its module for a few seconds
      vi.resetModules()
      let reads = 0
      vi.doMock('@/services/api', () => {
        const base = apiModule()
        return {
          apiService: {
            ...base.apiService,
            getBootstrapConfig: async () => {
              // The cached read and the direct one of the first refresh fail
              if (++reads <= 2) throw new Error('unreachable')
              return { authenticationRequired: false }
            },
          },
        }
      })

      await mountApp()
      vi.doUnmock('@/stores/auth')

      expect(scanJobsMock.store!.startSyncing).toHaveBeenCalledOnce()
    })
  })
})
