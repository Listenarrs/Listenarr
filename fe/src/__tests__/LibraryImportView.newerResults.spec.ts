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

vi.mock('@/stores/scanJobs', async () => (await import('./support/scanJobsFake')).scanJobsModule)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/scanJobsFake')).identityModule,
)

import { scanJob, scanJobsFake } from './support/scanJobsFake'
import LibraryImportView from '@/views/library/LibraryImportView.vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder, SystemReadiness } from '@/types'

const runningScan = () =>
  scanJob({ jobExternalId: 'job-1', rootFolderId: 2, rootFolderPath: '/srv/2' })

async function mountShowingRows() {
  const pinia = createPinia()
  setActivePinia(pinia)
  useRootFoldersStore().folders = [
    { id: 2, name: 'Folder 2', path: '/srv/2', isDefault: true } as unknown as RootFolder,
  ]
  useConfigurationStore().loadApplicationSettings = vi.fn().mockResolvedValue(undefined)
  useFilesystemReadinessStore().readiness = { filesystemReady: true } as unknown as SystemReadiness
  const store = useLibraryImportStore()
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
    scanJobsFake.jobs = []
    sessionStorage.clear()
    localStorage.clear()
  })

  it('shows neither a wheel nor a reveal while nothing is waited for', async () => {
    const { wrapper } = await mountShowingRows()

    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="results-reveal-found"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="results-reveal-content"]').attributes('aria-busy')).toBe(
      'false',
    )
  })

  // The old Scanning panel, spinner and fade are gone: the rows stay, greyed out under the wheel
  it('greys the rows out under a wheel with its line while a scan runs', async () => {
    const { wrapper } = await mountShowingRows()

    scanJobsFake.jobs = [runningScan()]
    await flushPromises()

    expect(wrapper.get('[data-testid="results-reveal-pending-text"]').text()).toBe(
      'Scanning Folder 2…',
    )
    const reveal = wrapper.get('[data-testid="results-reveal"]')
    expect(reveal.classes()).toContain('results-reveal-pending')
    // Only the greyed content is busy and out of the keyboard's reach, not the live region beside it
    expect(reveal.get('[data-testid="results-reveal-content"]').attributes('aria-busy')).toBe(
      'true',
    )
    expect(reveal.get('.results-section').element.closest('[inert]')).not.toBeNull()
    expect(reveal.get('.results-section').classes()).toContain('results-reveal-target')
    expect(reveal.text()).not.toContain('Scanning for unmatched audio files')
    expect(wrapper.find('[data-testid="results-refreshing"]').exists()).toBe(false)
  })

  it('greys a panel out under the wheel too, not only the rows', async () => {
    const { wrapper, store } = await mountShowingRows()
    store.items = {}
    await flushPromises()
    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(false)

    scanJobsFake.jobs = [runningScan()]
    await flushPromises()

    expect(wrapper.get('[data-testid="results-reveal-pending-text"]').text()).toBe(
      'Scanning Folder 2…',
    )
    const panel = wrapper.get('.state-panel')
    expect(panel.classes()).toContain('results-reveal-target')
    expect(panel.text()).toContain('No scan results yet')
  })

  it('tells the store the page is open, and that it was left', async () => {
    const { wrapper, store } = await mountShowingRows()
    const setPageShown = vi.spyOn(store, 'setPageShown')

    wrapper.unmount()

    expect(setPageShown).toHaveBeenCalledWith(false)
  })
})
