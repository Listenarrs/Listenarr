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

vi.mock('vue-router', async () => {
  const { reactive } = await import('vue')
  return {
    useRoute: () => reactive({ name: 'library-import', query: {} }),
    useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  }
})

import LibraryImportView from '@/views/library/LibraryImportView.vue'
import LibraryImportScanHistory from '@/components/domain/audiobook/LibraryImportScanHistory.vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { libraryImportScanJobEntryId, useJobsStore } from '@/stores/jobs'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder, SystemReadiness } from '@/types'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

// Two browsers on the same folder: this one's own last scan (11:06 PM) turned invalid with a server
// restart; the other browser scanned the folder later (11:41 PM) and found nothing
const scan = (
  jobExternalId: string,
  startedAt: string,
  extra: Partial<LibraryImportScanTask> = {},
): LibraryImportScanTask => ({
  jobExternalId,
  rootFolderId: 2,
  folderName: 'Folder 2',
  folderPath: '/srv/2',
  errorReason: null,
  status: 'done',
  startedAt,
  finishedAt: startedAt,
  error: null,
  itemCount: 0,
  ...extra,
})
const ownInvalid = () => scan('own', '2026-12-11T23:06:00Z', { status: 'invalid', itemCount: 4 })
const foreignDone = () =>
  scan('foreign', '2026-12-11T23:41:00Z', { startedElsewhere: true, itemCount: 0 })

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

describe('the scans of a folder, newest started first, whichever browser ran them', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
  })

  async function ownOlderThanForeign() {
    const view = mountView()
    await flushPromises()
    view.store.scanTask = ownInvalid()
    view.store.scanHistory = [foreignDone()]
    await flushPromises()
    return view
  }

  it('takes the newer scan of another browser as the folder’s latest, over this browser’s older one', async () => {
    const { store } = await ownOlderThanForeign()

    expect(store.latestScanOf(2)?.jobExternalId).toBe('foreign')
  })

  it('says all files are in the library, not that the results are gone', async () => {
    const { wrapper } = await ownOlderThanForeign()

    expect(wrapper.text()).toContain('All files are in your library')
    expect(wrapper.find('[data-testid="results-gone"]').exists()).toBe(false)
  })

  it('lists the scans newest first in the history and on the Jobs page', async () => {
    const { wrapper } = await ownOlderThanForeign()

    expect(
      wrapper
        .findComponent(LibraryImportScanHistory)
        .props('scans')
        .map((s: LibraryImportScanTask) => s.jobExternalId),
    ).toEqual(['foreign', 'own'])
    expect(useJobsStore().libraryImportJobs.map((job) => job.id)).toEqual([
      libraryImportScanJobEntryId('foreign'),
      libraryImportScanJobEntryId('own'),
    ])
  })

  it('keeps this browser’s newer scan first, and the current scan first when they started together', async () => {
    const { wrapper, store } = mountView()
    await flushPromises()
    store.scanTask = scan('own', '2026-12-11T23:41:00Z')
    store.scanHistory = [
      scan('same-time', '2026-12-11T23:41:00Z', { startedElsewhere: true }),
      scan('older', '2026-12-11T23:06:00Z', { startedElsewhere: true }),
    ]
    await flushPromises()

    expect(
      wrapper
        .findComponent(LibraryImportScanHistory)
        .props('scans')
        .map((s: LibraryImportScanTask) => s.jobExternalId),
    ).toEqual(['own', 'same-time', 'older'])
  })

  it('supersedes an older failed scan of this browser by the newer scan of another one', async () => {
    const { store } = mountView()
    await flushPromises()
    store.scanTask = scan('own', '2026-12-11T23:06:00Z', { status: 'failed', itemCount: null })
    store.scanHistory = [foreignDone()]
    await flushPromises()

    const job = useJobsStore().libraryImportJobs.find(
      (entry) => entry.id === libraryImportScanJobEntryId('own'),
    )
    expect(job?.stale).toBe(true)
  })
})
