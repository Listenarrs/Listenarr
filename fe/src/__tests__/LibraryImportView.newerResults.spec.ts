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
import { createPinia, setActivePinia } from 'pinia'

vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'library-import', query: {} }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}))

import LibraryImportView from '@/views/library/LibraryImportView.vue'
import { RESULTS_FADE_MS } from '@/stores/libraryImportResultsStaging'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder, SystemReadiness } from '@/types'

async function mountShowingRows() {
  const pinia = createPinia()
  setActivePinia(pinia)
  useRootFoldersStore().folders = [
    { id: 2, name: 'Folder 2', path: '/srv/2', isDefault: true } as unknown as RootFolder,
  ]
  useConfigurationStore().loadApplicationSettings = vi.fn().mockResolvedValue(undefined)
  useFilesystemReadinessStore().readiness = { filesystemReady: true } as unknown as SystemReadiness
  const store = useLibraryImportStore()
  store.checkScanResults = vi.fn().mockResolvedValue(undefined)
  store.initFromRootFolder = vi.fn(async (rootFolderId: number) => {
    store.rootFolderId = rootFolderId
    store.items = {
      '/srv/2/A.mp3': {
        id: '/srv/2/A.mp3',
        fullPath: '/srv/2/A.mp3',
        sourceFiles: ['/srv/2/A.mp3'],
        folderPath: '/srv/2',
        relativePath: 'A.mp3',
        folderName: 'A',
        format: 'MP3',
        fileCount: 1,
        selectedMatch: null,
        hasSearched: false,
        isSearching: false,
        selected: false,
      },
    }
  })
  const wrapper = mount(LibraryImportView, {
    global: {
      plugins: [pinia],
      stubs: { RootFolderFormModal: true, LibraryImportFooter: true, teleport: true },
    },
  })
  await flushPromises()
  return { wrapper, store }
}

describe('LibraryImportView while newer scan results are loaded', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
  })

  it('shows no loading state while the rows are not being replaced', async () => {
    const { wrapper } = await mountShowingRows()

    expect(wrapper.find('[data-testid="results-refreshing"]').exists()).toBe(false)
    expect(wrapper.find('.results-section').classes()).not.toContain('results-refreshing')
  })

  it('shows a spinner over the rows and fades them out for the fade duration', async () => {
    const { wrapper, store } = await mountShowingRows()

    store.refreshingResults = true
    await flushPromises()

    expect(wrapper.find('[data-testid="results-refreshing"]').exists()).toBe(true)
    const section = wrapper.get('.results-section')
    expect(section.classes()).toContain('results-refreshing')
    expect(section.attributes('aria-busy')).toBe('true')
    expect(section.attributes('style')).toContain(`--results-fade-ms: ${RESULTS_FADE_MS}ms`)
  })

  it('fades out and shows the spinner over a panel too, not only over rows', async () => {
    const { wrapper, store } = await mountShowingRows()
    store.items = {}
    await flushPromises()
    expect(wrapper.get('.state-panel').classes()).not.toContain('results-refreshing')

    store.refreshingResults = true
    await flushPromises()

    expect(wrapper.find('[data-testid="results-refreshing"]').exists()).toBe(true)
    const panel = wrapper.get('.state-panel')
    expect(panel.classes()).toContain('results-refreshing')
    expect(panel.attributes('aria-busy')).toBe('true')
  })

  it('tells the store the page is open, and that it was left', async () => {
    const { wrapper, store } = await mountShowingRows()
    const setPageShown = vi.spyOn(store, 'setPageShown')

    wrapper.unmount()

    expect(setPageShown).toHaveBeenCalledWith(false)
  })
})
