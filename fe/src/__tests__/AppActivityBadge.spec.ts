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
import { mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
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
  it('shows active move progress in the notification dropdown, and counts it on the bell', async () => {
    moveJobsMock.trackedJobs.push({
      jobId: 'move-1',
      audiobookId: 98,
      status: 'Running',
      progress: 42.4,
      phase: 'Verifying source',
      target: 'D:\\Listenarr Test\\Book',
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

    // The bell counts it, as on canary
    expect(wrapper.find(`${BELL_BUTTON} .notification-badge`).text()).toBe('1')
    await wrapper.find(BELL_BUTTON).trigger('click')

    const dropdown = wrapper.find(BELL_LIST)
    expect(dropdown.exists()).toBe(true)
    expect(dropdown.text()).toContain('Moving audiobook')
    expect(dropdown.text()).toContain('Verifying source')
    expect(dropdown.text()).toContain('42%')
    expect(dropdown.find('.progress-fill').attributes('style')).toContain('width: 42.4%')

    // And the jobs menu does not list it
    await wrapper.find(JOBS_BUTTON).trigger('click')
    expect(wrapper.find(JOBS_LIST).text()).not.toContain('Moving')
    expect(wrapper.find(`${JOBS_BUTTON} .notification-badge`).exists()).toBe(false)
  })

  // A book's folder scan is shown under the bell, as on canary, not listed as a job
  it('shows a folder scan under the bell in one notification, out of the jobs menu', async () => {
    const { default: AppComponent } = await import('@/App.vue')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})
    const pinia = createPinia()

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [pinia, router],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const { useScanNotificationsStore } = await import('@/stores/scanNotifications')
    const folderScan = (jobId: string) =>
      useScanNotificationsStore(pinia).jobs.find((job) => job.jobId === jobId)
    expect(scanSignalRMock.callback).not.toBeNull()

    const bellScanItem = () =>
      wrapper!
        .findAll(`${BELL_LIST} .notification-item`)
        .find((menuItem) => menuItem.text().includes('audiobook folder'))
    await wrapper.find(BELL_BUTTON).trigger('click')

    scanSignalRMock.callback?.({ jobId: 'scan-1', audiobookId: 42, status: 'Queued' })
    await wrapper.vm.$nextTick()
    expect(bellScanItem()?.text()).toContain('Scan queued: audiobook folder')
    expect(bellScanItem()?.text()).toContain('Waiting to scan folder')
    expect(bellScanItem()?.find('.progress-fill').classes()).toContain('indeterminate')
    expect(bellScanItem()?.find('.dismiss-btn').exists()).toBe(false)

    scanSignalRMock.callback?.({ jobId: 'scan-1', audiobookId: 42, status: 'Processing' })
    await wrapper.vm.$nextTick()
    expect(bellScanItem()?.text()).toContain('Scanning audiobook folder')

    scanSignalRMock.callback?.({
      jobId: 'scan-1',
      audiobookId: 42,
      status: 'Completed',
      found: 3,
      created: 2,
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll(`${BELL_LIST} .notification-item`)).toHaveLength(1)
    expect(bellScanItem()?.text()).toContain('Scan complete: audiobook folder')
    expect(bellScanItem()?.text()).toContain('3 files found · 2 added')
    expect(bellScanItem()?.find('.progress-fill').exists()).toBe(false)
    expect(folderScan('scan-1')).toMatchObject({ status: 'Completed', found: 3, created: 2 })

    await wrapper.find(JOBS_BUTTON).trigger('click')
    expect(wrapper.find(JOBS_LIST).text()).not.toContain('Scan')
  })

  it('shows a failed folder scan under the bell, and lets it be dismissed and cleared', async () => {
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
    await vi.waitFor(() => expect(scanSignalRMock.callback).not.toBeNull())
    await wrapper.find(BELL_BUTTON).trigger('click')
    const bellText = () => wrapper!.find(BELL_LIST).text()

    scanSignalRMock.callback?.({ jobId: 'scan-2', audiobookId: 42, status: 'Queued' })
    scanSignalRMock.callback?.({
      jobId: 'scan-2',
      audiobookId: 42,
      status: 'Failed',
      error: 'Folder not found',
    })
    await wrapper.vm.$nextTick()
    expect(bellText()).toContain('Scan failed: audiobook folder')
    expect(bellText()).toContain('Folder not found')

    await wrapper.find(`${BELL_LIST} .dismiss-btn`).trigger('click')
    expect(bellText()).not.toContain('Scan failed')

    scanSignalRMock.callback?.({ jobId: 'scan-3', audiobookId: 42, status: 'Queued' })
    scanSignalRMock.callback?.({ jobId: 'scan-3', audiobookId: 42, status: 'Completed' })
    await wrapper.vm.$nextTick()
    expect(bellText()).toContain('Scan complete: audiobook folder')
    await wrapper.find(`${BELL_LIST} .clear-btn`).trigger('click')
    expect(bellText()).not.toContain('Scan complete')
  })

  it('reconciles a missed terminal scan update from the authoritative status endpoint', async () => {
    scanJobStatusMock.mockResolvedValue({
      id: 'scan-reconcile',
      audiobookId: 42,
      status: 'Completed',
      enqueuedAt: '2026-08-08T12:00:00Z',
      canRequeue: true,
    })

    const { default: AppComponent } = await import('@/App.vue')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})
    const pinia = createPinia()

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [pinia, router],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const { useScanNotificationsStore } = await import('@/stores/scanNotifications')
    const folderScan = (jobId: string) =>
      useScanNotificationsStore(pinia).jobs.find((job) => job.jobId === jobId)

    scanSignalRMock.callback?.({
      jobId: 'scan-reconcile',
      audiobookId: 42,
      status: 'Queued',
    })
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(scanJobStatusMock).toHaveBeenCalledWith('scan-reconcile')

    expect(folderScan('scan-reconcile')).toMatchObject({ status: 'Completed' })
    await wrapper.find(BELL_BUTTON).trigger('click')
    const bell = wrapper.find(BELL_LIST)
    expect(bell.text()).toContain('Scan complete: audiobook folder')
    expect(bell.text()).toContain('Folder scan completed')
    expect(bell.text()).not.toContain('Waiting to scan folder')
    expect(bell.text()).not.toContain('0 files found')
  })

  it('stops scan status reconciliation while logged out and resumes after re-authentication', async () => {
    const authState = reactive({
      user: { authenticated: true },
      loadCurrentUser: vi.fn(async () => undefined),
      logout: vi.fn(async () => undefined),
    })
    vi.doMock('@/stores/auth', () => ({
      useAuthStore: () => authState,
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
    await new Promise((resolve) => setTimeout(resolve, 20))

    scanSignalRMock.callback?.({
      jobId: 'scan-auth-lifecycle',
      audiobookId: 42,
      status: 'Queued',
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(scanJobStatusMock).toHaveBeenCalled()

    const callsBeforeLogout = scanJobStatusMock.mock.calls.length
    authState.user.authenticated = false
    await wrapper.vm.$nextTick()
    await new Promise((resolve) => setTimeout(resolve, 1600))
    expect(scanJobStatusMock).toHaveBeenCalledTimes(callsBeforeLogout)

    authState.user.authenticated = true
    await wrapper.vm.$nextTick()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(scanJobStatusMock.mock.calls.length).toBeGreaterThan(callsBeforeLogout)
  })

  it('fails closed when the authoritative scan job no longer exists', async () => {
    scanJobStatusMock.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }))

    const { default: AppComponent } = await import('@/App.vue')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})
    const pinia = createPinia()

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [pinia, router],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const { useScanNotificationsStore } = await import('@/stores/scanNotifications')
    const folderScan = (jobId: string) =>
      useScanNotificationsStore(pinia).jobs.find((job) => job.jobId === jobId)

    scanSignalRMock.callback?.({
      jobId: 'scan-lost',
      audiobookId: 42,
      status: 'Queued',
    })
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(folderScan('scan-lost')).toMatchObject({
      status: 'Failed',
      error: expect.stringContaining('Scan status is no longer available'),
    })
    await wrapper.find(BELL_BUTTON).trigger('click')
    const bell = wrapper.find(BELL_LIST)
    expect(bell.text()).toContain('Scan failed: audiobook folder')
    expect(bell.text()).toContain('Scan status is no longer available')
    expect(bell.text()).not.toContain('Waiting to scan folder')
  })

  it('does not regress a fast manual scan when completion arrives before queued', async () => {
    const { default: AppComponent } = await import('@/App.vue')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady().catch(() => {})
    const pinia = createPinia()

    wrapper = mount(AppComponent, {
      global: {
        stubs: { RouterLink: RouterLinkStub, RouterView: true },
        plugins: [pinia, router],
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const { useScanNotificationsStore } = await import('@/stores/scanNotifications')
    const folderScan = (jobId: string) =>
      useScanNotificationsStore(pinia).jobs.find((job) => job.jobId === jobId)

    scanSignalRMock.callback?.({ jobId: 'scan-fast', audiobookId: 42, status: 'Processing' })
    scanSignalRMock.callback?.({
      jobId: 'scan-fast',
      audiobookId: 42,
      status: 'Completed',
      found: 1,
      created: 1,
    })
    await wrapper.vm.$nextTick()
    await wrapper.find(BELL_BUTTON).trigger('click')
    expect(wrapper.find(BELL_LIST).text()).not.toContain('scan-fast')
    expect(wrapper.find(BELL_LIST).text()).not.toContain('Scan complete')

    scanSignalRMock.callback?.({ jobId: 'scan-fast', audiobookId: 42, status: 'Queued' })
    await wrapper.vm.$nextTick()

    expect(folderScan('scan-fast')).toMatchObject({ status: 'Completed', found: 1, created: 1 })
    const bell = wrapper.find(BELL_LIST)
    expect(bell.text()).toContain('Scan complete: audiobook folder')
    expect(bell.text()).toContain('1 file found · 1 added')
    expect(bell.text()).not.toContain('Scan queued')
  })

  // As on canary, the bell counts what it lists, and opening it reads nothing away (the cog counts
  // the jobs not read yet)
})
