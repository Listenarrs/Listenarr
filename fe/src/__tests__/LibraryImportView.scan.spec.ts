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
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'

vi.mock('vue-router', async () => (await import('./support/libraryImportViewRoute')).routerModule)
vi.mock('@/stores/scanJobs', async () => (await import('./support/scanJobsFake')).scanJobsModule)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/scanJobsFake')).identityModule,
)

import { clearScans, scanJobsFake, setScanTask } from './support/scanJobsFake'
import { mountView, task } from './support/libraryImportViewScan'
import { routeQuery, routeState, routerReplace } from './support/libraryImportViewRoute'
import { useLibraryImportStore } from '@/stores/libraryImport'

describe('LibraryImportView when the address changes while it is open', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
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

// The server's scans reach a fresh tab a moment after it opens: the page must wait for them before it
// reads the address and the scan
describe('LibraryImportView opened while a scan of the browser runs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
    sessionStorage.clear()
    localStorage.clear()
  })

  const restoreRunningScan = () =>
    new Promise<void>((resolve) =>
      setTimeout(() => {
        setScanTask(task(3))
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
    await vi.waitFor(() => expect(scanJobsFake.whenSynced).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 10))
    await flushPromises()

    expect(store.triggerScan).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="scan-running-modal"]').exists()).toBe(true)
  })
})

describe('LibraryImportView opened from "Scan for unmatched files"', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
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
    setScanTask(task(2))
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
    const { wrapper } = mountView()
    await flushPromises()
    const section = () => wrapper.get('.scan-section')
    expect(section().attributes('data-scan-id')).toBeUndefined()

    setScanTask({ ...task(2), jobExternalId: 'scan-a' })
    await flushPromises()
    expect(section().attributes('data-scan-id')).toBe('scan-a')
    expect(section().attributes('data-scan-status')).toBe('running')

    setScanTask({ ...task(2, 'done'), jobExternalId: 'scan-a' })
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
      setScanTask(task(2))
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

      setScanTask(task(2, 'done'))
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
        setScanTask(task(2))
        return false
      })

      await wrapper.get('[data-testid="scan-button"]').trigger('click')
      await flushPromises()

      expect(modal(wrapper).exists()).toBe(true)
    })

    // The modal belongs to the scan it was opened for: gone with it, never shown for the next one
    it('is gone with its scan, and not shown again for the next one', async () => {
      const { wrapper } = await clickScanWhileFolder2Scans(3)

      setScanTask(null)
      await flushPromises()
      expect(modal(wrapper).exists()).toBe(false)

      setScanTask({ ...task(2), jobExternalId: 'scan-new' })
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
      setScanTask(task(2, 'done'))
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
    setScanTask(task(runningFolder))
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
    setScanTask(task(3, 'done'))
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
    setScanTask(task(3, 'done'))
    const { wrapper, store } = mountView({ keepPinia: pinia })
    await flushPromises()

    expect(store.initFromRootFolder).toHaveBeenCalledWith(3)
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
  })

  it('brings back the latest scan of the session after a reload, failure included', async () => {
    routeQuery.value = {}
    setScanTask({ ...task(3, 'failed'), errorReason: 'folder-unavailable' })
    const { wrapper, store } = mountView()
    await flushPromises()

    expect(store.scanTask).toMatchObject({ rootFolderId: 3, status: 'failed' })
    expect((wrapper.get('select.folder-select').element as HTMLSelectElement).value).toBe('3')
    expect(wrapper.get('[data-testid="scan-error"]').text()).toContain('Folder became unavailable')
  })
})
