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
import { reasonShown } from './support/reasonShown'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue')
  return {
    useRoute: () => reactive({ name: 'library-import', query: {} }),
    useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  }
})

vi.mock('@/stores/scanJobs', async () => (await import('./support/scanJobsFake')).scanJobsModule)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/scanJobsFake')).identityModule,
)

import { clearScans, setScanHistory, setScanTask } from './support/scanJobsFake'
import LibraryImportView from '@/views/library/LibraryImportView.vue'
import { useLibraryImportStore, type LibraryImportScanTask } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder, SystemReadiness } from '@/types'

const folder = (id: number, isDefault = false) =>
  ({ id, name: `Folder ${id}`, path: `/srv/${id}`, isDefault }) as unknown as RootFolder

const WAITING_FOR_YOU = {
  reason: 'queued' as const,
  blockedBy: { rootFolderPath: '/srv/3', startedAt: '2026-10-21T10:30:00Z' },
}

const scanOf = (
  rootFolderId: number,
  extra: Partial<LibraryImportScanTask> = {},
): LibraryImportScanTask => ({
  jobExternalId: `job-${rootFolderId}`,
  rootFolderId,
  folderName: `Folder ${rootFolderId}`,
  folderPath: `/srv/${rootFolderId}`,
  errorReason: null,
  status: 'running',
  startedAt: '2026-10-21T10:40:00Z',
  finishedAt: null,
  error: null,
  itemCount: null,
  ...extra,
})

// The pages a test mounted: they share the scan model of the spec, so none outlives its test
const mountedPages: VueWrapper[] = []
afterEach(() => mountedPages.splice(0).forEach((page) => page.unmount()))

async function mountView() {
  const pinia = createPinia()
  setActivePinia(pinia)
  useRootFoldersStore().folders = [folder(2, true), folder(3)]
  useConfigurationStore().loadApplicationSettings = vi.fn(() => Promise.resolve())
  useFilesystemReadinessStore().readiness = { filesystemReady: true } as unknown as SystemReadiness
  const store = useLibraryImportStore()
  store.initFromRootFolder = vi.fn(async (rootFolderId: number) => {
    store.rootFolderId = rootFolderId
  })
  store.cancelScan = vi.fn().mockResolvedValue(undefined)
  const wrapper = mount(LibraryImportView, {
    global: {
      plugins: [pinia],
      stubs: { RootFolderFormModal: true, LibraryImportFooter: true, teleport: true },
    },
  })
  mountedPages.push(wrapper)
  await flushPromises()
  return { wrapper, store }
}

describe('LibraryImportView when a scan waits for the user', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
    sessionStorage.clear()
    localStorage.clear()
  })

  // The scan belongs to the browser: whichever folder the page shows, the question comes at once
  it('asks what to do at once, whichever folder it shows', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)

    setScanTask(scanOf(3, { status: 'queued', waitingForUser: WAITING_FOR_YOU }))
    await flushPromises()

    expect(wrapper.get('[data-testid="waiting-modal"]').text()).toContain(
      'Another scan is running: yours starts after it',
    )
  })

  it('says in the folder status line that the scan waits for the choice of the user', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(3)

    setScanTask(scanOf(3, { status: 'queued', waitingForUser: WAITING_FOR_YOU }))
    await flushPromises()

    // The Jobs page's words
    const header = wrapper.get('[data-testid="results-header"]').text()
    expect(header).toContain('Waiting for you')
    expect(header).not.toContain('your choice')
    expect(wrapper.get('.state-panel').text()).not.toContain('Scanning for unmatched')
  })

  it('says in the status line that the scan waits for the scan it follows to stop, when that one ended', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(3)

    setScanTask(scanOf(3, { status: 'queued', waitingForStop: { endedAs: 'canceled' } }))
    await flushPromises()

    expect(wrapper.get('[data-testid="results-header"]').text()).toContain(
      'Waiting for the canceled scan to stop',
    )
    expect(wrapper.find('[data-testid="waiting-modal"]').exists()).toBe(false)
  })

  it('does not say it in the status line of another folder', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)

    setScanTask(scanOf(3, { status: 'queued', waitingForUser: WAITING_FOR_YOU }))
    await flushPromises()

    expect(wrapper.get('[data-testid="results-header"]').text()).not.toContain('Waiting for you')
  })
})

describe('LibraryImportView when the user answers what a scan waits for', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
    sessionStorage.clear()
    localStorage.clear()
  })

  // The modal is asked on any folder and says "this folder": the answer shows the scan's folder
  it('shows the folder of the scan on Queue my scan', async () => {
    const { wrapper, store } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)
    store.stopWaitingForUser = vi.fn().mockResolvedValue(undefined)
    setScanTask(scanOf(3, { status: 'queued', waitingForUser: WAITING_FOR_YOU }))
    await flushPromises()

    await wrapper.get('[data-testid="waiting-decide"]').trigger('click')
    await flushPromises()

    expect(store.stopWaitingForUser).toHaveBeenCalledExactlyOnceWith('job-3')
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
    expect(store.initFromRootFolder).toHaveBeenLastCalledWith(3)
  })

  it('keeps the folder shown when the user cancels their own scan', async () => {
    const { wrapper, store } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)
    vi.mocked(store.initFromRootFolder).mockClear()
    setScanTask(scanOf(3, { status: 'queued', waitingForUser: WAITING_FOR_YOU }))
    await flushPromises()

    await wrapper.get('[data-testid="waiting-cancel"]').trigger('click')
    await flushPromises()

    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('2')
    expect(store.initFromRootFolder).not.toHaveBeenCalled()
  })

  // Scan met a scan starting (another tab's): the page said so. That start is then answered queued:
  // the question of the waiting modal replaces the notice of the running modal
  it('shows the question alone when the scan the running modal speaks of starts waiting', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)
    setScanTask(scanOf(3, { status: 'starting' }))
    await flushPromises()
    await wrapper.get('[data-testid="scan-button"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="scan-running-modal"]').exists()).toBe(true)

    setScanTask(
      scanOf(3, {
        status: 'queued',
        waitingForUser: WAITING_FOR_YOU,
      }),
    )
    await flushPromises()

    expect(wrapper.find('[data-testid="scan-running-modal"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="waiting-modal"]').exists()).toBe(true)
  })
})

describe('LibraryImportView when a scan is being canceled', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
    sessionStorage.clear()
    localStorage.clear()
  })

  it('says it is canceling, with Cancel Scan disabled, until the server answers', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(3)

    setScanTask(scanOf(3, { status: 'canceling' }))
    await flushPromises()

    expect(wrapper.get('[data-testid="results-header"]').text()).toContain('Canceling…')
    const cancel = wrapper.get('[data-testid="cancel-scan-button"]')
    expect(cancel.attributes('disabled')).toBeDefined()
    // On a wrapper: a disabled button shows no tooltip in every browser
    expect(cancel.attributes('title')).toBeUndefined()
    expect(reasonShown({ element: cancel.element.parentElement! })).toBe(
      'The cancel is on its way to the server',
    )
  })
})

describe('LibraryImportView when the scan running is of another folder', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
    sessionStorage.clear()
    localStorage.clear()
  })

  it('says why Cancel Scan is disabled: the scan is of another folder, to show first', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)

    setScanTask(scanOf(3))
    await flushPromises()

    const cancel = wrapper.get('[data-testid="cancel-scan-button"]')
    expect(cancel.attributes('disabled')).toBeDefined()
    expect(reasonShown({ element: cancel.element.parentElement! })).toBe(
      'The scan running is of Folder 3: show that folder to cancel it',
    )
  })

  it('gives no reason on the folder being scanned, where Cancel Scan works', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(3)

    setScanTask(scanOf(3))
    await flushPromises()

    const cancel = wrapper.get('[data-testid="cancel-scan-button"]')
    expect(cancel.attributes('disabled')).toBeUndefined()
    expect(reasonShown({ element: cancel.element.parentElement! })).toBeUndefined()
  })

  // Another browser's scan, found in the server's list: in the history, not the page's current scan
  it('reads Scanning for a scan of the folder shown another browser started, and sends the cancel to Jobs', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(3)

    setScanHistory([scanOf(3, { startedElsewhere: true })])
    await flushPromises()

    expect(wrapper.get('[data-testid="results-reveal-pending-text"]').text()).toBe(
      'Another browser is scanning Folder 3…',
    )
    expect(wrapper.text()).not.toContain('Scanning for unmatched')
    const cancel = wrapper.get('[data-testid="cancel-scan-button"]')
    expect(cancel.attributes('disabled')).toBeDefined()
    expect(reasonShown({ element: cancel.element.parentElement! })).toBe(
      'Another browser started this scan: cancel it from the Jobs page, where you are asked first',
    )
  })

  it('does not read Scanning on another folder than the one the other browser scans', async () => {
    const { wrapper } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)

    setScanHistory([scanOf(3, { startedElsewhere: true })])
    await flushPromises()

    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(false)
  })

  it('gives no reason when no scan runs', async () => {
    const { wrapper } = await mountView()

    expect(
      reasonShown({
        element: wrapper.get('[data-testid="cancel-scan-button"]').element.parentElement!,
      }),
    ).toBeUndefined()
  })
})
