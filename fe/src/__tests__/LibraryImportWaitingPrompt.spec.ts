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
import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

const libraryImportStore = reactive({
  scanTask: null as LibraryImportScanTask | null,
  stopWaitingForUser: vi.fn(),
  cancelScan: vi.fn(),
})
const rootFoldersStore = reactive({
  folders: [{ id: 2, name: 'Podcasts', path: '/srv/other' }],
})
vi.mock('@/stores/libraryImport', () => ({ useLibraryImportStore: () => libraryImportStore }))
vi.mock('@/stores/rootFolders', () => ({ useRootFoldersStore: () => rootFoldersStore }))

import LibraryImportWaitingPrompt from '@/components/domain/audiobook/LibraryImportWaitingPrompt.vue'

const BLOCKED_BY = { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:30:00Z' }

const waitingScan = (
  reason: 'joined' | 'queued',
  blockedBy = BLOCKED_BY,
): LibraryImportScanTask => ({
  jobExternalId: 'job-1',
  rootFolderId: 1,
  folderName: 'Audiobooks A',
  status: reason === 'joined' ? 'running' : 'queued',
  startedAt: '2026-10-21T10:40:00Z',
  finishedAt: null,
  error: null,
  itemCount: null,
  waitingForUser: { reason, blockedBy },
})

const mountPrompt = () =>
  mount(LibraryImportWaitingPrompt, { global: { stubs: { teleport: true } } })

describe('LibraryImportWaitingPrompt', () => {
  beforeEach(() => {
    libraryImportStore.scanTask = null
    libraryImportStore.stopWaitingForUser.mockReset()
    libraryImportStore.cancelScan.mockReset()
  })

  it('asks nothing while no scan waits for the user', () => {
    libraryImportStore.scanTask = { ...waitingScan('joined'), waitingForUser: undefined }

    expect(mountPrompt().find('[data-testid="waiting-modal"]').exists()).toBe(false)
  })

  it('names the other scan by the name of its root folder when it is one of them', () => {
    libraryImportStore.scanTask = waitingScan('queued')

    const text = mountPrompt().get('[data-testid="waiting-modal"]').text()

    expect(text).toContain('Another scan is running')
    expect(text).toContain('Podcasts')
  })

  it('names the other scan by the path the server gave when no root folder has it', () => {
    libraryImportStore.scanTask = waitingScan('joined', {
      ...BLOCKED_BY,
      rootFolderPath: '/srv/unknown',
    })

    expect(mountPrompt().get('[data-testid="waiting-modal"]').text()).toContain('/srv/unknown')
  })

  it('stops the page settling the scan for the user when they follow or wait', async () => {
    libraryImportStore.scanTask = waitingScan('joined')

    await mountPrompt().get('[data-testid="waiting-decide"]').trigger('click')

    expect(libraryImportStore.stopWaitingForUser).toHaveBeenCalledExactlyOnceWith('job-1')
    expect(libraryImportStore.cancelScan).not.toHaveBeenCalled()
  })

  it('tells the page the user decided, for it to show the scan’s folder', async () => {
    libraryImportStore.scanTask = waitingScan('joined')
    libraryImportStore.stopWaitingForUser.mockResolvedValue(undefined)
    const wrapper = mountPrompt()

    await wrapper.get('[data-testid="waiting-decide"]').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('decided')).toHaveLength(1)
  })

  it('tells the page nothing when the scan is no longer the one asked about', async () => {
    libraryImportStore.scanTask = waitingScan('joined')
    // Another tab replaced it while the decision was being saved
    libraryImportStore.stopWaitingForUser.mockImplementation(async () => {
      libraryImportStore.scanTask = { ...waitingScan('joined'), jobExternalId: 'job-2' }
    })
    const wrapper = mountPrompt()

    await wrapper.get('[data-testid="waiting-decide"]').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('decided')).toBeUndefined()
  })

  it('cancels this page’s own scan on Cancel my scan', async () => {
    libraryImportStore.scanTask = waitingScan('queued')

    await mountPrompt().get('[data-testid="waiting-cancel"]').trigger('click')

    expect(libraryImportStore.cancelScan).toHaveBeenCalledExactlyOnceWith('job-1')
    expect(libraryImportStore.stopWaitingForUser).not.toHaveBeenCalled()
  })

  it('goes with the waiting: gone once the user decided, in this tab or another', async () => {
    libraryImportStore.scanTask = waitingScan('joined')
    const wrapper = mountPrompt()

    libraryImportStore.scanTask = { ...waitingScan('joined'), waitingForUser: undefined }
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="waiting-modal"]').exists()).toBe(false)
  })
})
