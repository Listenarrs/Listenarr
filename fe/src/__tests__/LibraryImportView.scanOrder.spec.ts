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
import { OTHER_ORIGIN, scanJob, scanJobsFake } from './support/scanJobsFake'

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

import LibraryImportView from '@/views/library/LibraryImportView.vue'
import LibraryImportScanHistory from '@/components/domain/audiobook/LibraryImportScanHistory.vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder, SystemReadiness } from '@/types'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

// Two browsers on the same folder: this one's own last scan (11:06 PM) expired with a server restart; the
// other browser scanned the folder later (11:41 PM) and found nothing
const scan = (
  jobExternalId: string,
  startedAt: string,
  extra: Parameters<typeof scanJob>[0] = {},
) =>
  scanJob({
    jobExternalId,
    rootFolderId: 2,
    rootFolderPath: '/srv/2',
    status: 'done',
    startedAt,
    finishedAt: startedAt,
    itemCount: 0,
    ...extra,
  })
const ownExpired = () => scan('own', '2026-12-11T23:06:00Z', { status: 'expired', itemCount: 4 })
const foreignDone = () =>
  scan('foreign', '2026-12-11T23:41:00Z', { origin: OTHER_ORIGIN, itemCount: 0 })

function mountView() {
  const pinia = createPinia()
  setActivePinia(pinia)
  useRootFoldersStore().folders = [
    { id: 2, name: 'Folder 2', path: '/srv/2', isDefault: true } as unknown as RootFolder,
  ]
  useConfigurationStore().loadApplicationSettings = vi.fn(() => Promise.resolve())
  useFilesystemReadinessStore().readiness = { filesystemReady: true } as unknown as SystemReadiness
  const store = useLibraryImportStore()
  store.initFromRootFolder = vi.fn(async (id: number) => {
    store.rootFolderId = id
  })
  const wrapper = mount(LibraryImportView, {
    global: {
      plugins: [pinia],
      stubs: { RootFolderFormModal: true, LibraryImportFooter: true, teleport: true },
    },
  })
  return { wrapper, store }
}

const historyIds = (wrapper: ReturnType<typeof mountView>['wrapper']) =>
  wrapper
    .findComponent(LibraryImportScanHistory)
    .props('scans')
    .map((s: LibraryImportScanTask) => s.jobExternalId)

describe('the scans of a folder, newest started first, whichever browser ran them', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    scanJobsFake.jobs = []
  })

  async function ownOlderThanForeign() {
    const view = mountView()
    await flushPromises()
    scanJobsFake.jobs = [foreignDone(), ownExpired()]
    await flushPromises()
    return view
  }

  it('says all files are in the library, not that the results are gone', async () => {
    const { wrapper } = await ownOlderThanForeign()

    expect(wrapper.text()).toContain('All files are in your library')
    expect(wrapper.find('[data-testid="results-gone"]').exists()).toBe(false)
  })

  it('lists the scans newest first in the history', async () => {
    const { wrapper } = await ownOlderThanForeign()

    expect(historyIds(wrapper)).toEqual(['foreign', 'own'])
  })

  it('keeps this browser’s newer scan first, and the current scan first when they started together', async () => {
    const { wrapper } = mountView()
    await flushPromises()
    scanJobsFake.jobs = [
      scan('own', '2026-12-11T23:41:00Z'),
      scan('same-time', '2026-12-11T23:41:00Z', { origin: OTHER_ORIGIN }),
      scan('older', '2026-12-11T23:06:00Z', { origin: OTHER_ORIGIN }),
    ]
    await flushPromises()

    expect(historyIds(wrapper)).toEqual(['own', 'same-time', 'older'])
  })
})
