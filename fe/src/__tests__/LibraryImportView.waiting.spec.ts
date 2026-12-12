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
import { useLibraryImportStore, type LibraryImportScanTask } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import type { RootFolder, SystemReadiness } from '@/types'

const folder = (id: number, isDefault = false) =>
  ({ id, name: `Folder ${id}`, path: `/srv/${id}`, isDefault }) as unknown as RootFolder

const WAITING_FOR_YOU = {
  reason: 'joined' as const,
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
  await flushPromises()
  return { wrapper, store }
}

describe('LibraryImportView when a scan waits for the user', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
  })

  // The scan belongs to the browser: whichever folder the page shows, the question comes at once
  it('asks what to do at once, whichever folder it shows', async () => {
    const { wrapper, store } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)

    store.scanTask = scanOf(3, { joined: true, waitingForUser: WAITING_FOR_YOU })
    await flushPromises()

    expect(wrapper.get('[data-testid="waiting-modal"]').text()).toContain(
      'Another browser is already scanning this folder',
    )
  })

  it('says in the folder status line that the scan waits for the choice of the user', async () => {
    const { wrapper, store } = await mountView()
    await wrapper.get('select.folder-select').setValue(3)

    store.scanTask = scanOf(3, { joined: true, waitingForUser: WAITING_FOR_YOU })
    await flushPromises()

    expect(wrapper.get('[data-testid="results-header"]').text()).toContain(
      'Waiting for your choice',
    )
    expect(wrapper.get('.state-panel').text()).not.toContain('Scanning for unmatched')
  })

  it('does not say it in the status line of another folder', async () => {
    const { wrapper, store } = await mountView()
    await wrapper.get('select.folder-select').setValue(2)

    store.scanTask = scanOf(3, { joined: true, waitingForUser: WAITING_FOR_YOU })
    await flushPromises()

    expect(wrapper.get('[data-testid="results-header"]').text()).not.toContain(
      'Waiting for your choice',
    )
  })
})

describe('LibraryImportView when a scan is being canceled', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    localStorage.clear()
  })

  it('says it is canceling, with Cancel Scan disabled, until the server answers', async () => {
    const { wrapper, store } = await mountView()
    await wrapper.get('select.folder-select').setValue(3)

    store.scanTask = scanOf(3, { status: 'canceling' })
    await flushPromises()

    expect(wrapper.get('[data-testid="results-header"]').text()).toContain('Canceling…')
    const cancel = wrapper.get('[data-testid="cancel-scan-button"]')
    expect(cancel.attributes('disabled')).toBeDefined()
    // On a wrapper: a disabled button shows no tooltip in every browser
    expect(cancel.attributes('title')).toBeUndefined()
    expect(cancel.element.parentElement?.getAttribute('title')).toBe(
      'The cancel is on its way to the server',
    )
  })
})
