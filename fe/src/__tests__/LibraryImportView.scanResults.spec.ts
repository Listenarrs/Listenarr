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

import { clearScans, scanJobsFake, setScanHistory, setScanTask } from './support/scanJobsFake'
import { folder, mountView, task } from './support/libraryImportViewScan'
import { routeQuery, routerReplace } from './support/libraryImportViewRoute'
import RootFolderFormModal from '@/components/settings/RootFolderFormModal.vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { libraryImportScanJobEntryId, useJobsStore } from '@/stores/jobs'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { RESULTS_FADE_MS } from '@/stores/libraryImportResultsStaging'

describe('LibraryImportView opened from "Scan for unmatched files"', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
    sessionStorage.clear()
    // The scans every tab of the browser shares
    localStorage.clear()
  })
  describe("the results of a folder's latest scan", () => {
    it('shows the wheel with the line of the scan while the folder shown is scanned', async () => {
      routeQuery.value = {}
      const { wrapper } = mountView()
      await flushPromises()
      setScanTask(task(2))
      await flushPromises()

      expect(wrapper.get('[data-testid="results-reveal-pending-text"]').text()).toBe(
        'Scanning Folder 2…',
      )
      expect(wrapper.text()).not.toContain('Scanning for unmatched audio files...')
    })

    it('shows why the scan failed instead of results, and the results of another folder', async () => {
      routeQuery.value = {}
      const { wrapper } = mountView()
      await flushPromises()
      setScanTask({ ...task(2, 'failed'), errorReason: 'folder-inaccessible' })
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
    it.each(['expired'] as const)(
      'says the results of the folder’s last scan are no longer available when it is %s, instead of no results yet',
      async (status) => {
        routeQuery.value = {}
        const { wrapper } = mountView()
        await flushPromises()
        setScanTask(task(2, status))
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
      setScanTask({ ...task(2, 'done'), itemCount: 0 })
      await flushPromises()

      expect(store.scanStatus).toBe('idle')
      expect(wrapper.text()).toContain('All files are in your library')
      expect(wrapper.text()).not.toContain('No scan results yet')
      expect(wrapper.find('[data-testid="results-gone"]').exists()).toBe(false)
    })

    // The server no longer vouches for a scan it expired or forgot, even one that found nothing:
    // saying all files are in the library would be a claim no other browser can see
    it.each(['expired'] as const)(
      'says the results are no longer available after a scan that found nothing and became %s',
      async (status) => {
        routeQuery.value = {}
        const { wrapper } = mountView()
        await flushPromises()
        setScanTask({ ...task(2, status), itemCount: 0 })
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
        scanJobsFake.folderResults = getSaved as never
        const { wrapper, store } = mountView({ realInit: true })
        await flushPromises()
        expect(store.itemList).toHaveLength(1)
        expect(wrapper.find('[data-testid="results-gone"]').exists()).toBe(false)

        // The server restarted; the tab is shown again
        getSaved.mockResolvedValue({ items: [], lastScannedAt: null })
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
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

      setScanTask({ ...task(2, 'failed'), errorReason: 'folder-unavailable' })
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
        const { wrapper } = mountView()
        await flushPromises()
        setScanTask({ ...task(2, 'canceled'), errorReason })
        await flushPromises()

        const panel = wrapper.get('[data-testid="scan-error"]')
        expect(panel.text()).toContain(title)
        expect(panel.text()).toContain(text)
        expect(wrapper.get('[data-testid="results-header"]').text()).toContain('Scan canceled')
      },
    )

    it('shows the error of an older failed scan kept in the history', async () => {
      routeQuery.value = {}
      const { wrapper } = mountView()
      await flushPromises()
      setScanHistory([
        { ...task(2, 'failed'), jobExternalId: 'scan-old', errorReason: 'folder-changed' },
      ])
      setScanTask({ ...task(3, 'done'), jobExternalId: 'scan-new' })
      await flushPromises()

      expect(wrapper.get('[data-testid="scan-error"]').text()).toContain(
        'Folder changed during the scan',
      )
    })

    it('says why a scan could not start, with the reason the request gave', async () => {
      routeQuery.value = {}
      const { wrapper } = mountView()
      await flushPromises()
      setScanTask({
        ...task(2, 'failed'),
        errorReason: 'start-failed',
        error: 'Network down',
      })
      await flushPromises()

      const error = wrapper.get('[data-testid="scan-error"]')
      expect(error.text()).toContain('Scan could not start')
      expect(error.text()).toContain('Network down')
    })
  })

  it('shows no scan bar, and always offers the scan history', async () => {
    routeQuery.value = {}
    const { wrapper } = mountView()
    await flushPromises()
    expect(wrapper.get('[data-testid="scan-history-toggle"]').text()).toBe(
      'Show scan history (last 10)',
    )

    setScanTask({ ...task(2), jobExternalId: 'scan-a' })
    await flushPromises()
    expect(wrapper.find('[data-testid="scan-task"]').exists()).toBe(false)

    setScanHistory([{ ...task(3, 'done'), jobExternalId: 'scan-old' }])
    await wrapper.get('[data-testid="scan-history-toggle"]').trigger('click')
    const lines = wrapper.findAll('[data-testid="scan-history-item"]')
    expect(lines).toHaveLength(2)
    expect(lines[0]!.text()).toContain('Folder 2')
    expect(lines[1]!.text()).toContain('Folder 3')
  })

  // A folder's latest scan is what it shows: the Jobs page can't clear it, so its reason stays
  it("keeps showing the reason of its folder's latest failed scan, which the job log can't clear", async () => {
    routeQuery.value = {}
    const { wrapper } = mountView()
    await flushPromises()
    setScanTask({
      ...task(2, 'failed'),
      jobExternalId: 'scan-failed',
      errorReason: 'folder-changed',
    })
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
    scanJobsFake.folderResults = vi.fn().mockResolvedValue({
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
