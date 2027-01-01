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
import { afterEach, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { scanJobsFake } from './scanJobsFake'
import LibraryImportView from '@/views/library/LibraryImportView.vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder, SystemReadiness } from '@/types'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

// What the specs of the Library Import page share: its route and router (a vue-router stand-in the specs
// mock the package with), the folders and scans they set up, and the page mounted on them

export const task = (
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
  itemCount: ['done', 'replaced', 'expired'].includes(status) ? 4 : null,
})

export const folder = (id: number, isDefault = false) =>
  ({ id, name: `Folder ${id}`, path: `/srv/${id}`, isDefault }) as unknown as RootFolder

// The pages a test mounted: they share the scan model of the spec, so none outlives its test
const mountedPages: VueWrapper[] = []
afterEach(() => mountedPages.splice(0).forEach((page) => page.unmount()))

export function mountView({
  realInit = false,
  keepPinia,
  settingsLoad = Promise.resolve(),
  restoreScans,
}: {
  realInit?: boolean
  keepPinia?: Pinia
  settingsLoad?: Promise<void>
  // What fetching the server's scans does, when it is not at once
  restoreScans?: () => Promise<void>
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
  if (restoreScans) scanJobsFake.whenSynced = vi.fn(restoreScans)
  const store = useLibraryImportStore()
  // Like the real one, it shows the folder at once
  if (!realInit)
    store.initFromRootFolder = vi.fn(async (rootFolderId: number) => {
      store.rootFolderId = rootFolderId
    })
  store.triggerScan = vi.fn().mockResolvedValue(undefined)
  store.cancelScan = vi.fn().mockResolvedValue(undefined)
  const wrapper = mount(LibraryImportView, {
    global: {
      plugins: [pinia],
      stubs: { RootFolderFormModal: true, LibraryImportFooter: true, teleport: true },
    },
  })
  mountedPages.push(wrapper)
  return { wrapper, store }
}
