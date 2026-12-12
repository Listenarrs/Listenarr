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
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'

const routeQuery = vi.hoisted(() => ({ value: {} as Record<string, string> }))
const routerReplace = vi.hoisted(() => vi.fn())
const routerPush = vi.hoisted(() => vi.fn())
// The route of the page, reactive like vue-router's: a test changes it to navigate while the page
// stays mounted (the same route with another query reuses the page)
const routeState = vi.hoisted(() => ({
  route: null as null | { name: string; query: Record<string, string | undefined> },
}))
vi.mock('vue-router', async () => {
  const { reactive } = await import('vue')
  return {
    // One route per mounted page: the pages earlier tests left mounted keep their own
    useRoute: () => {
      routeState.route = reactive({ name: 'library-import', query: routeQuery.value })
      return routeState.route
    },
    useRouter: () => ({ replace: routerReplace, push: routerPush }),
  }
})

import LibraryImportView from '@/views/library/LibraryImportView.vue'
import RootFolderFormModal from '@/components/settings/RootFolderFormModal.vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { libraryImportScanJobEntryId, useJobsStore } from '@/stores/jobs'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import { apiService } from '@/services/api'
import { NEWER_RESULTS_FADE_MS } from '@/stores/libraryImportNewerResults'
import type { RootFolder, SystemReadiness } from '@/types'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

const task = (
  rootFolderId: number,
  status: LibraryImportScanTask['status'] = 'running',
): LibraryImportScanTask => ({
  jobExternalId: `job-${rootFolderId}`,
  rootFolderId,
  folderName: `Folder ${rootFolderId}`,
  folderPath: `/srv/${rootFolderId}`,
  errorReason: null,
  status,
  startedAt: '2026-10-21T10:40:00Z',
  finishedAt: status === 'running' ? null : '2026-10-21T10:42:00Z',
  error: null,
  itemCount: ['done', 'replaced', 'expired', 'invalid'].includes(status) ? 4 : null,
})

const folder = (id: number, isDefault = false) =>
  ({ id, name: `Folder ${id}`, path: `/srv/${id}`, isDefault }) as unknown as RootFolder

function mountView({
  realInit = false,
  keepPinia,
  settingsLoad = Promise.resolve(),
  restoreScans,
}: {
  realInit?: boolean
  keepPinia?: Pinia
  settingsLoad?: Promise<void>
  // What the store's restore of the saved scans does, when it is not the real one
  restoreScans?: (store: ReturnType<typeof useLibraryImportStore>) => Promise<void>
} = {}) {
  const pinia = keepPinia ?? createPinia()
  setActivePinia(pinia)
  const rootFolders = useRootFoldersStore()
  rootFolders.folders = [folder(2, true), folder(3)]
  const config = useConfigurationStore()
  config.loadApplicationSettings = vi.fn(() => settingsLoad)
  useFilesystemReadinessStore().readiness = {
    filesystemReady: true,
  } as unknown as SystemReadiness
  const store = useLibraryImportStore()
  // Like the real one, it shows the folder at once
  if (!realInit)
    store.initFromRootFolder = vi.fn(async (rootFolderId: number) => {
      store.rootFolderId = rootFolderId
    })
  store.triggerScan = vi.fn().mockResolvedValue(undefined)
  store.cancelScan = vi.fn().mockResolvedValue(undefined)
  if (restoreScans) store.checkScanResults = vi.fn(() => restoreScans(store))
  const wrapper = mount(LibraryImportView, {
    global: {
      plugins: [pinia],
      stubs: { RootFolderFormModal: true, LibraryImportFooter: true, teleport: true },
    },
  })
  return { wrapper, store }
}

describe('LibraryImportView when the address changes while it is open', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    // The scans every tab of the browser shares
    localStorage.clear()
  })

  function navigate(query: Record<string, string | undefined>, name = 'library-import') {
    routeState.route!.name = name
    routeState.route!.query = query
  }

  it('shows the folder a link asks for', async () => {
    routeQuery.value = { rootFolder: '2' }
    const { wrapper, store } = mountView()
    await flushPromises()

    navigate({ rootFolder: '3' })
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenLastCalledWith(3)
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
    expect(wrapper.get('[data-testid="results-header"]').text()).toContain('Folder 3')
  })

  it('scans the folder a link asks to scan', async () => {
    routeQuery.value = { rootFolder: '2' }
    const { store } = mountView()
    await flushPromises()

    navigate({ rootFolder: '3', scan: '1' })
    await flushPromises()

    expect(store.triggerScan).toHaveBeenCalledWith(3)
    expect(routerReplace).toHaveBeenLastCalledWith({ query: { rootFolder: '3', scan: undefined } })
  })

  it('says so when a link asks for a folder that no longer exists', async () => {
    routeQuery.value = { rootFolder: '2' }
    const { wrapper } = mountView()
    await flushPromises()

    navigate({ rootFolder: '99' })
    await flushPromises()

    expect(wrapper.find('[data-testid="requested-folder-missing"]').exists()).toBe(true)
  })

  it('keeps the address on the folder picked in the list, without loading it twice', async () => {
    routeQuery.value = { rootFolder: '2' }
    const { wrapper, store } = mountView()
    await flushPromises()

    await wrapper.get('select.folder-select').setValue(3)
    await flushPromises()
    expect(routerReplace).toHaveBeenLastCalledWith({ query: { rootFolder: '3' } })
    const loads = vi.mocked(store.initFromRootFolder).mock.calls.length

    // The router applies that address
    navigate({ rootFolder: '3' })
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenCalledTimes(loads)
  })

  it('drops a scan request that names no folder from the address', async () => {
    routeQuery.value = { rootFolder: '2' }
    const { store } = mountView()
    await flushPromises()
    routerReplace.mockClear()

    navigate({ scan: '1' })
    await flushPromises()

    expect(routerReplace).toHaveBeenCalledWith({ query: { scan: undefined } })
    expect(store.triggerScan).not.toHaveBeenCalled()
  })

  it('does nothing while leaving the page', async () => {
    routeQuery.value = { rootFolder: '2' }
    const { store } = mountView()
    await flushPromises()
    const loads = vi.mocked(store.initFromRootFolder).mock.calls.length

    navigate({ rootFolder: '3' }, 'jobs')
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenCalledTimes(loads)
  })
})

// A browser grants the lock the scans are restored under later, so a fresh tab has no scan for a
// moment: the page must wait for them before it reads the address and the scan
describe('LibraryImportView opened while a scan of the browser runs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
  })

  const restoreRunningScan = (store: ReturnType<typeof useLibraryImportStore>) =>
    new Promise<void>((resolve) =>
      setTimeout(() => {
        store.scanTask = task(3)
        resolve()
      }, 0),
    )

  it("opens on the running scan's folder when the address names none", async () => {
    routeQuery.value = {}
    const { store } = mountView({ restoreScans: restoreRunningScan })
    await vi.waitFor(() => expect(store.initFromRootFolder).toHaveBeenCalled())
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenLastCalledWith(3)
  })

  it('shows a scan is running instead of starting one when a link asks to scan another folder', async () => {
    routeQuery.value = { rootFolder: '2', scan: '1' }
    const { wrapper, store } = mountView({ restoreScans: restoreRunningScan })
    await vi.waitFor(() => expect(store.checkScanResults).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 10))
    await flushPromises()

    expect(store.triggerScan).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="scan-running-modal"]').exists()).toBe(true)
  })
})

describe('LibraryImportView opened from "Scan for unmatched files"', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    // The scans every tab of the browser shares
    localStorage.clear()
  })

  it('selects the requested folder, scans it once and drops the scan request from the address', async () => {
    routeQuery.value = { rootFolder: '3', scan: '1' }
    const { store } = mountView()
    await flushPromises()

    // Scanned directly: no load first, so changing the list meanwhile can't redirect the scan
    expect(store.initFromRootFolder).not.toHaveBeenCalled()
    expect(store.triggerScan).toHaveBeenCalledWith(3)
    expect(routerReplace).toHaveBeenCalledWith({ query: { rootFolder: '3', scan: undefined } })
  })

  it('lets other folders be browsed while a scan runs, and keeps Scan available', async () => {
    routeQuery.value = {}
    const { wrapper, store } = mountView()
    await flushPromises()

    store.rootFolderId = 2
    store.scanTask = task(2)
    await flushPromises()
    expect(wrapper.get('select.folder-select').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="scan-button"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="scan-button"]').text()).toBe('Scan')

    await wrapper.get('select.folder-select').setValue(3)
    await flushPromises()
    expect(store.initFromRootFolder).toHaveBeenLastCalledWith(3)
    expect(store.cancelScan).not.toHaveBeenCalled()
  })

  it('names the current scan and its status on the scan section, as it changes', async () => {
    routeQuery.value = {}
    const { wrapper, store } = mountView()
    await flushPromises()
    const section = () => wrapper.get('.scan-section')
    expect(section().attributes('data-scan-id')).toBeUndefined()

    store.scanTask = { ...task(2), jobExternalId: 'scan-a' }
    await flushPromises()
    expect(section().attributes('data-scan-id')).toBe('scan-a')
    expect(section().attributes('data-scan-status')).toBe('running')

    store.scanTask = { ...task(2, 'done'), jobExternalId: 'scan-a' }
    await flushPromises()
    expect(section().attributes('data-scan-status')).toBe('done')
  })

  // One scan at a time: Scan while one runs says so, shows that scan, and starts nothing
  describe('Scan while a scan runs', () => {
    const modal = (wrapper: ReturnType<typeof mountView>['wrapper']) =>
      wrapper.find('[data-testid="scan-running-modal"]')

    async function clickScanWhileFolder2Scans(shown: number) {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(shown)
      store.scanTask = task(2)
      await flushPromises()
      vi.mocked(store.initFromRootFolder).mockClear()
      await wrapper.get('[data-testid="scan-button"]').trigger('click')
      await flushPromises()
      return { wrapper, store }
    }

    it('says a scan is already running, showing that scan as it goes', async () => {
      const { wrapper, store } = await clickScanWhileFolder2Scans(3)

      expect(modal(wrapper).exists()).toBe(true)
      const details = modal(wrapper).text()
      expect(details).toContain('A scan is already running')
      expect(details).toContain('Folder 2')
      expect(details).toContain('/srv/2')
      expect(details).toContain(
        new Date('2026-10-21T10:40:00Z').toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
      )
      expect(details).toContain('Running')
      expect(store.triggerScan).not.toHaveBeenCalled()
      expect(store.cancelScan).not.toHaveBeenCalled()

      store.scanTask = task(2, 'done')
      await flushPromises()
      expect(modal(wrapper).text()).toContain('Done')
    })

    it('shows the folder of that scan on Follow its results', async () => {
      const { wrapper, store } = await clickScanWhileFolder2Scans(3)

      await modal(wrapper).get('.modal-footer-actions button').trigger('click')
      await flushPromises()

      expect(modal(wrapper).exists()).toBe(false)
      expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('2')
      expect(store.initFromRootFolder).toHaveBeenCalledWith(2)
      expect(store.triggerScan).not.toHaveBeenCalled()
    })

    it('does nothing on Close', async () => {
      const { wrapper, store } = await clickScanWhileFolder2Scans(3)

      await modal(wrapper).get('.cancel-button').trigger('click')
      await flushPromises()

      expect(modal(wrapper).exists()).toBe(false)
      expect(store.triggerScan).not.toHaveBeenCalled()
      expect(store.cancelScan).not.toHaveBeenCalled()
      expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
    })

    it('says so too when the folder shown is the one being scanned', async () => {
      const { wrapper, store } = await clickScanWhileFolder2Scans(2)

      expect(modal(wrapper).exists()).toBe(true)
      expect(store.triggerScan).not.toHaveBeenCalled()
    })

    it('leaves the folder shown as it is on Follow when that scan is of it', async () => {
      const { wrapper, store } = await clickScanWhileFolder2Scans(2)

      await modal(wrapper).get('.modal-footer-actions button').trigger('click')
      await flushPromises()

      expect(modal(wrapper).exists()).toBe(false)
      expect(store.initFromRootFolder).not.toHaveBeenCalled()
    })

    // Another tab started a scan between this page's check and the store's decision: nothing
    // started, so the page says a scan is already running
    it('says so too when a scan started elsewhere meanwhile', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      vi.mocked(store.triggerScan).mockImplementation(async () => {
        store.scanTask = task(2)
        return false
      })

      await wrapper.get('[data-testid="scan-button"]').trigger('click')
      await flushPromises()

      expect(modal(wrapper).exists()).toBe(true)
    })

    // The modal belongs to the scan it was opened for: gone with it, never shown for the next one
    it('is gone with its scan, and not shown again for the next one', async () => {
      const { wrapper, store } = await clickScanWhileFolder2Scans(3)

      store.scanTask = null
      await flushPromises()
      expect(modal(wrapper).exists()).toBe(false)

      store.scanTask = { ...task(2), jobExternalId: 'scan-new' }
      await flushPromises()
      expect(modal(wrapper).exists()).toBe(false)
    })

    it('is not there again once the page is left and opened again', async () => {
      const { wrapper } = await clickScanWhileFolder2Scans(3)
      expect(modal(wrapper).exists()).toBe(true)
      wrapper.unmount()

      const { wrapper: reopened } = mountView()
      await flushPromises()

      expect(modal(reopened).exists()).toBe(false)
    })

    it('scans at once when no scan runs', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanTask = task(2, 'done')
      await flushPromises()

      await wrapper.get('[data-testid="scan-button"]').trigger('click')
      await flushPromises()

      expect(modal(wrapper).exists()).toBe(false)
      expect(store.triggerScan).toHaveBeenCalledWith(2)
    })
  })

  it.each([
    ['another folder', 2],
    ['the folder already being scanned', 3],
  ])('says a scan is already running when Settings asks to scan %s', async (_, runningFolder) => {
    routeQuery.value = { rootFolder: '3', scan: '1' }
    const pinia = createPinia()
    setActivePinia(pinia)
    localStorage.setItem('listenarr.libraryImport.scanTask.v2', JSON.stringify(task(runningFolder)))
    useLibraryImportStore().scanTask = task(runningFolder)
    const { wrapper, store } = mountView({ keepPinia: pinia })
    await flushPromises()

    expect(wrapper.find('[data-testid="scan-running-modal"]').exists()).toBe(true)
    expect(store.triggerScan).not.toHaveBeenCalled()
    // The requested folder is shown
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
  })

  it("shows the folder picked last when coming back to the page, not the latest scan's", async () => {
    routeQuery.value = {}
    const pinia = createPinia()
    setActivePinia(pinia)
    const leftStore = useLibraryImportStore()
    // Folder 3 scanned, then folder 2 picked in the list before leaving
    localStorage.setItem('listenarr.libraryImport.scanTask.v2', JSON.stringify(task(3, 'done')))
    leftStore.scanTask = task(3, 'done')
    leftStore.rootFolderId = 2
    const { wrapper, store } = mountView({ keepPinia: pinia })
    await flushPromises()

    expect(store.initFromRootFolder).not.toHaveBeenCalled()
    expect(store.rootFolderId).toBe(2)
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('2')
  })

  it("shows the latest scan's folder when the page shows no folder yet", async () => {
    routeQuery.value = {}
    const pinia = createPinia()
    setActivePinia(pinia)
    localStorage.setItem('listenarr.libraryImport.scanTask.v2', JSON.stringify(task(3, 'done')))
    useLibraryImportStore().scanTask = task(3, 'done')
    const { wrapper, store } = mountView({ keepPinia: pinia })
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenCalledWith(3)
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
  })

  it('brings back the latest scan of the session after a reload, failure included', async () => {
    routeQuery.value = {}
    localStorage.setItem(
      'listenarr.libraryImport.scanTask.v2',
      JSON.stringify({ ...task(3, 'failed'), errorReason: 'folder-unavailable' }),
    )
    const { wrapper, store } = mountView()
    await flushPromises()

    expect(store.scanTask).toMatchObject({ rootFolderId: 3, status: 'failed' })
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
    expect(wrapper.get('[data-testid="scan-error"]').text()).toContain('Folder became unavailable')
  })

  describe('Cancel Scan', () => {
    const cancelButton = (wrapper: ReturnType<typeof mountView>['wrapper']) =>
      wrapper.get('[data-testid="cancel-scan-button"]')
    const joinedModal = (wrapper: ReturnType<typeof mountView>['wrapper']) =>
      wrapper.find('[data-testid="cancel-joined-modal"]')

    // Started from another browser: canceling it stops it there too, so the page asks first
    it('asks first before canceling a scan started from another browser', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(2)
      store.scanTask = { ...task(2), joined: true }
      await flushPromises()

      await cancelButton(wrapper).trigger('click')
      await flushPromises()
      expect(joinedModal(wrapper).text()).toContain('started from another browser')
      expect(store.cancelScan).not.toHaveBeenCalled()

      await joinedModal(wrapper).get('.cancel-button').trigger('click')
      await flushPromises()
      expect(joinedModal(wrapper).exists()).toBe(false)
      expect(store.cancelScan).not.toHaveBeenCalled()

      await cancelButton(wrapper).trigger('click')
      await flushPromises()
      await joinedModal(wrapper).get('.btn-danger').trigger('click')
      await flushPromises()
      expect(store.cancelScan).toHaveBeenCalledExactlyOnceWith('job-2')
    })

    // The scan it joined is not the page's job: while it only waits for it, canceling stops nobody's
    // scan, so there is nothing to ask
    it('cancels at once, without asking, a joined scan the page still waits for', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(2)
      store.scanTask = {
        ...task(2),
        joined: true,
        waitingForUser: {
          reason: 'joined',
          blockedBy: { rootFolderPath: '/srv/2', startedAt: '2026-10-21T10:30:00Z' },
        },
      }
      await flushPromises()

      await cancelButton(wrapper).trigger('click')
      await flushPromises()

      expect(joinedModal(wrapper).exists()).toBe(false)
      expect(store.cancelScan).toHaveBeenCalledExactlyOnceWith('job-2')
    })

    // Another tab made another joined scan current while the question was open: the question was
    // about the first one, it goes, and nothing is canceled
    it('closes the question when another scan replaces the one it asks about', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(2)
      store.scanTask = { ...task(2), joined: true }
      await flushPromises()
      await cancelButton(wrapper).trigger('click')
      await flushPromises()

      store.scanTask = { ...task(2), jobExternalId: 'another-scan', joined: true }
      await flushPromises()

      expect(joinedModal(wrapper).exists()).toBe(false)
      expect(store.cancelScan).not.toHaveBeenCalled()
    })

    // The scan ended while the user read the question (the other browser canceled it, or it
    // finished): nothing left to cancel, the question goes
    it('closes the question when the joined scan ends meanwhile', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(2)
      store.scanTask = { ...task(2), joined: true }
      await flushPromises()
      await cancelButton(wrapper).trigger('click')
      await flushPromises()

      store.scanTask = { ...task(2, 'done'), joined: true }
      await flushPromises()

      expect(joinedModal(wrapper).exists()).toBe(false)
      expect(store.cancelScan).not.toHaveBeenCalled()
    })

    it('is offered but disabled when no scan runs', async () => {
      routeQuery.value = {}
      const { wrapper } = mountView()
      await flushPromises()

      expect(cancelButton(wrapper).text()).toBe('Cancel Scan')
      expect(cancelButton(wrapper).attributes('disabled')).toBeDefined()
    })

    it('is enabled only on the folder being scanned, and cancels its scan', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanTask = task(3)
      await flushPromises()
      expect(cancelButton(wrapper).attributes('disabled')).toBeDefined()

      await wrapper.get('select.folder-select').setValue(3)
      await flushPromises()
      expect(cancelButton(wrapper).attributes('disabled')).toBeUndefined()
      expect(cancelButton(wrapper).classes()).toContain('btn-danger')

      await cancelButton(wrapper).trigger('click')
      expect(store.cancelScan).toHaveBeenCalledWith('job-3')
    })

    it('is disabled again once the scan has finished', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanTask = task(2)
      await flushPromises()
      expect(cancelButton(wrapper).attributes('disabled')).toBeUndefined()

      store.scanTask = task(2, 'done')
      await flushPromises()

      expect(cancelButton(wrapper).attributes('disabled')).toBeDefined()
    })
  })

  describe("the results of a folder's latest scan", () => {
    it('shows the scanning panel while the folder shown is scanned', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanTask = task(2)
      await flushPromises()

      expect(wrapper.text()).toContain('Scanning for unmatched audio files...')
    })

    it('shows why the scan failed instead of results, and the results of another folder', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanTask = { ...task(2, 'failed'), errorReason: 'folder-inaccessible' }
      await flushPromises()

      const error = wrapper.get('[data-testid="scan-error"]')
      expect(error.text()).toContain('Folder not accessible')
      expect(error.text()).toContain('Listenarr could not open this root folder safely.')
      expect(wrapper.text()).not.toContain('No scan results yet')

      await wrapper.get('select.folder-select').setValue(3)
      await flushPromises()
      expect(wrapper.find('[data-testid="scan-error"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('No scan results yet')
    })

    // The server says its results are gone: it expired them, or has no trace of the job
    it.each(['expired', 'invalid'] as const)(
      'says the results of the folder’s last scan are no longer available when it is %s, instead of no results yet',
      async (status) => {
        routeQuery.value = {}
        const { wrapper, store } = mountView()
        await flushPromises()
        store.scanTask = task(2, status)
        await flushPromises()

        const gone = wrapper.get('[data-testid="results-gone"]')
        expect(gone.text()).toContain('Results no longer available')
        expect(gone.text()).toContain('Scan again to see them.')
        expect(wrapper.text()).not.toContain('No scan results yet')
        expect(wrapper.text()).not.toContain('All files are in your library')

        await wrapper.get('select.folder-select').setValue(3)
        await flushPromises()
        expect(wrapper.find('[data-testid="results-gone"]').exists()).toBe(false)
      },
    )

    it('keeps saying all files are in the library after a scan that found nothing, once the server forgot it', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanTask = { ...task(2, 'done'), itemCount: 0 }
      await flushPromises()

      expect(store.scanStatus).toBe('idle')
      expect(wrapper.text()).toContain('All files are in your library')
      expect(wrapper.text()).not.toContain('No scan results yet')
      expect(wrapper.find('[data-testid="results-gone"]').exists()).toBe(false)
    })

    // The server no longer vouches for a scan it expired or forgot, even one that found nothing:
    // saying all files are in the library would be a claim no other browser can see
    it.each(['expired', 'invalid'] as const)(
      'says the results are no longer available after a scan that found nothing and became %s',
      async (status) => {
        routeQuery.value = {}
        const { wrapper, store } = mountView()
        await flushPromises()
        store.scanTask = { ...task(2, status), itemCount: 0 }
        await flushPromises()

        expect(wrapper.text()).not.toContain('All files are in your library')
        expect(wrapper.get('[data-testid="results-gone"]').text()).toContain(
          'Results no longer available',
        )
      },
    )

    // Reverses the earlier rule (rows already shown stay): the rows a tab shows are the server's
    // current results, so once the server has none the rows go and the panel says why
    it('clears the rows already shown and says the results are no longer available, once the server has none', async () => {
      routeQuery.value = {}
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const savedItem = {
          fullPath: '/srv/2/Book.mp3',
          sourceFiles: ['/srv/2/Book.mp3'],
          bookFolder: '/srv/2',
          relativePath: 'Book',
          title: 'Book',
          author: null,
          series: null,
          asin: null,
          format: 'MP3',
          fileCount: 1,
        }
        const getSaved = vi.fn().mockResolvedValue({
          items: [savedItem],
          lastScannedAt: '2026-10-21T10:42:00Z',
        })
        ;(apiService as unknown as Record<string, unknown>).getSavedUnmatchedFiles = getSaved
        const { wrapper, store } = mountView({ realInit: true })
        await flushPromises()
        expect(store.itemList).toHaveLength(1)
        expect(wrapper.find('[data-testid="results-gone"]').exists()).toBe(false)

        // The server restarted; the tab is shown again
        getSaved.mockResolvedValue({ items: [], lastScannedAt: null })
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(NEWER_RESULTS_FADE_MS)
        await flushPromises()

        expect(store.itemList).toHaveLength(0)
        const gone = wrapper.get('[data-testid="results-gone"]')
        expect(gone.text()).toContain('Results no longer available')
        expect(wrapper.text()).not.toContain('No scan results yet')
      } finally {
        vi.useRealTimers()
      }
    })

    // The failure panel hides the rows: the header neither counts them nor says it scanned
    it('says in the header the scan failed, without counting the rows it hides', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.lastScannedAt = '2026-10-21T10:42:00Z'
      store.items = {
        '/srv/2/Book.mp3': {
          id: '/srv/2/Book.mp3',
          fullPath: '/srv/2/Book.mp3',
          sourceFiles: ['/srv/2/Book.mp3'],
          folderPath: '/srv/2',
          relativePath: 'Book',
          folderName: 'Book',
          format: 'MP3',
          fileCount: 1,
          selectedMatch: null,
          hasSearched: false,
          isSearching: false,
          selected: false,
        },
      } as unknown as typeof store.items
      await flushPromises()
      expect(wrapper.get('[data-testid="results-header"]').text()).toContain('1 unmatched')

      store.scanTask = { ...task(2, 'failed'), errorReason: 'folder-unavailable' }
      await flushPromises()

      const header = wrapper.get('[data-testid="results-header"]').text()
      expect(header).toContain('Scan failed')
      expect(header).not.toContain('unmatched')
      expect(header).not.toContain('Last scanned')
    })

    it.each([
      ['canceled-here', 'Scan canceled', 'You canceled this scan'],
      ['canceled-elsewhere', 'Scan canceled from another browser', 'canceled from another browser'],
    ])(
      'says the scan was canceled (%s) instead of showing the previous results',
      async (errorReason, title, text) => {
        routeQuery.value = {}
        const { wrapper, store } = mountView()
        await flushPromises()
        store.scanTask = { ...task(2, 'canceled'), errorReason }
        await flushPromises()

        const panel = wrapper.get('[data-testid="scan-error"]')
        expect(panel.text()).toContain(title)
        expect(panel.text()).toContain(text)
        expect(wrapper.get('[data-testid="results-header"]').text()).toContain('Scan canceled')
      },
    )

    it('shows the error of an older failed scan kept in the history', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanHistory = [
        { ...task(2, 'failed'), jobExternalId: 'scan-old', errorReason: 'folder-changed' },
      ]
      store.scanTask = { ...task(3, 'done'), jobExternalId: 'scan-new' }
      await flushPromises()

      expect(wrapper.get('[data-testid="scan-error"]').text()).toContain(
        'Folder changed during the scan',
      )
    })

    it('says why a scan could not start, with the reason the request gave', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      store.scanTask = {
        ...task(2, 'failed'),
        errorReason: 'start-failed',
        error: 'Network down',
      }
      await flushPromises()

      const error = wrapper.get('[data-testid="scan-error"]')
      expect(error.text()).toContain('Scan could not start')
      expect(error.text()).toContain('Network down')
    })
  })

  it('shows no scan bar, and always offers the scan history', async () => {
    routeQuery.value = {}
    const { wrapper, store } = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="scan-history-toggle"]').text()).toBe(
      'Show scan history (last 10)',
    )

    store.scanTask = { ...task(2), jobExternalId: 'scan-a' }
    await flushPromises()
    expect(wrapper.find('[data-testid="scan-task"]').exists()).toBe(false)

    store.scanHistory = [{ ...task(3, 'done'), jobExternalId: 'scan-old' }]
    await wrapper.get('[data-testid="scan-history-toggle"]').trigger('click')
    const lines = wrapper.findAll('[data-testid="scan-history-item"]')
    expect(lines).toHaveLength(2)
    expect(lines[0]!.text()).toContain('Folder 2')
    expect(lines[1]!.text()).toContain('Folder 3')
  })

  it("leads from a history line to its folder, and labels it with its job's phase as it changes", async () => {
    routeQuery.value = {}
    const { wrapper, store } = mountView()
    await flushPromises()
    store.scanTask = { ...task(3), jobExternalId: 'scan-a' }
    await wrapper.get('[data-testid="scan-history-toggle"]').trigger('click')
    const line = () => wrapper.findAll('[data-testid="scan-history-item"]')
    const phase = (n: number) => line()[n]!.get('[data-testid="job-phase"]').text()
    expect(phase(0)).toBe('In progress')

    await line()[0]!.get('[data-testid="scan-history-link"]').trigger('click')
    expect(routerPush).toHaveBeenLastCalledWith({
      name: 'library-import',
      query: { rootFolder: '3' },
    })

    store.scanTask = { ...task(3, 'done'), jobExternalId: 'scan-a' }
    await flushPromises()
    expect(phase(0)).toBe('Finished')

    // A newer scan of the same folder, and the server says the older one was replaced: it goes
    // stale and loses its link
    store.scanHistory = [{ ...store.scanTask, status: 'replaced' }]
    store.scanTask = { ...task(3), jobExternalId: 'scan-b' }
    await flushPromises()
    expect(phase(0)).toBe('In progress')
    expect(phase(1)).toBe('Stale')
    expect(line()[1]!.find('[data-testid="scan-history-link"]').exists()).toBe(false)
  })

  // A folder's latest scan is what it shows: the Jobs page can't clear it, so its reason stays
  it("keeps showing the reason of its folder's latest failed scan, which the job log can't clear", async () => {
    routeQuery.value = {}
    const { wrapper, store } = mountView()
    await flushPromises()
    store.scanTask = {
      ...task(2, 'failed'),
      jobExternalId: 'scan-failed',
      errorReason: 'folder-changed',
    }
    await flushPromises()
    expect(wrapper.find('[data-testid="scan-error"]').exists()).toBe(true)

    useJobsStore().dismiss(libraryImportScanJobEntryId('scan-failed'))
    await flushPromises()

    expect(wrapper.find('[data-testid="scan-error"]').exists()).toBe(true)
  })

  it('shows the folder being matched when coming back to the page during Start Matching', async () => {
    routeQuery.value = {}
    const pinia = createPinia()
    setActivePinia(pinia)
    const store = useLibraryImportStore()
    store.rootFolderId = 3
    store.isProcessing = true
    const { wrapper, store: sameStore } = mountView({ keepPinia: pinia })
    await flushPromises()

    expect(sameStore.initFromRootFolder).not.toHaveBeenCalled()
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
  })

  // The address names the folder shown, so a link to the folder shown before works
  it('names in the address a folder added from the page, which it then shows', async () => {
    routeQuery.value = { rootFolder: '2' }
    const { wrapper, store } = mountView()
    await flushPromises()
    const rootFolders = useRootFoldersStore()
    rootFolders.load = vi.fn(async () => {
      rootFolders.folders = [folder(2, true), folder(3), folder(5)]
    })
    routerReplace.mockClear()
    const chooseAnotherFolder = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Choose another folder'))!
    await chooseAnotherFolder.trigger('click')

    wrapper.findComponent(RootFolderFormModal).vm.$emit('saved', folder(5))
    await flushPromises()

    expect(store.rootFolderId).toBe(5)
    expect(routerReplace).toHaveBeenLastCalledWith({ query: { rootFolder: '5' } })
  })

  // Left while it was still opening: it no longer shows a folder nor touches the address, which
  // belongs to the next page by then
  it('does nothing more once the page is left while it was still opening', async () => {
    routeQuery.value = {}
    let settingsLoaded!: () => void
    const { wrapper, store } = mountView({
      settingsLoad: new Promise<void>((resolve) => (settingsLoaded = resolve)),
    })
    await flushPromises()

    wrapper.unmount()
    settingsLoaded()
    await flushPromises()

    expect(store.initFromRootFolder).not.toHaveBeenCalled()
    expect(routerReplace).not.toHaveBeenCalled()
  })

  it('opens the default folder without scanning when nothing is requested', async () => {
    routeQuery.value = {}
    const { store } = mountView()
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenCalledWith(2)
    expect(store.triggerScan).not.toHaveBeenCalled()
    expect(routerReplace).not.toHaveBeenCalled()
  })

  it('says a requested folder no longer exists, opens the default one and does not scan it', async () => {
    routeQuery.value = { rootFolder: '99', scan: '1' }
    const { wrapper, store } = mountView()
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenCalledWith(2)
    expect(store.triggerScan).not.toHaveBeenCalled()
    expect(wrapper.get('[data-testid="requested-folder-missing"]').text()).toContain(
      'This root folder no longer exists',
    )
    // Nothing is left to ask for: a reload opens the page normally
    expect(routerReplace).toHaveBeenCalledWith({
      query: { rootFolder: undefined, scan: undefined },
    })

    // Scanning the default folder clears the message
    await (wrapper.vm as unknown as { startScan: () => Promise<void> }).startScan()
    await flushPromises()
    expect(store.triggerScan).toHaveBeenCalledWith(2)
    expect(wrapper.find('[data-testid="requested-folder-missing"]').exists()).toBe(false)
  })

  it("keeps the missing-folder message above the default folder's saved results", async () => {
    routeQuery.value = { rootFolder: '99', scan: '1' }
    // The real store loads the default folder's saved results
    ;(apiService as unknown as Record<string, unknown>).getSavedUnmatchedFiles = vi
      .fn()
      .mockResolvedValue({
        items: [
          {
            fullPath: '/srv/2/Book.mp3',
            sourceFiles: ['/srv/2/Book.mp3'],
            bookFolder: '/srv/2',
            relativePath: 'Book',
            title: 'Book',
            author: null,
            series: null,
            asin: null,
            format: 'MP3',
            fileCount: 1,
          },
        ],
        lastScannedAt: '2026-10-19T10:00:00Z',
      })
    const { wrapper, store } = mountView({ realInit: true })
    await flushPromises()

    expect(store.scanStatus).toBe('done')
    expect(store.itemList).toHaveLength(1)
    expect(wrapper.find('[data-testid="requested-folder-missing"]').exists()).toBe(true)
    expect(store.triggerScan).not.toHaveBeenCalled()
    expect(routerReplace).toHaveBeenCalledWith({
      query: { rootFolder: undefined, scan: undefined },
    })
  })

  it('clears the missing-folder message when another folder is picked', async () => {
    routeQuery.value = { rootFolder: '99' }
    const { wrapper } = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="requested-folder-missing"]').exists()).toBe(true)

    await wrapper.get('select.folder-select').setValue(3)
    await flushPromises()
    expect(wrapper.find('[data-testid="requested-folder-missing"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('No scan results yet')
  })
})
