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
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { transferAudiobookFiles } = vi.hoisted(() => ({
  transferAudiobookFiles: vi.fn(),
}))

vi.mock('@/services/api', () => ({
  apiService: { transferAudiobookFiles },
}))

import TransferFilesModal from '@/components/domain/audiobook/TransferFilesModal.vue'
import { useLibraryStore } from '@/stores/library'
import type { Audiobook } from '@/types'

const source = {
  id: 1,
  title: 'Arcanum Unbounded',
  files: [
    { id: 11, path: '/library/Arcanum Unbounded/part1.m4b' },
    { id: 12, path: '/library/Arcanum Unbounded/part2.m4b' },
  ],
} as unknown as Audiobook

const target = { id: 2, title: 'Warbreaker', fileCount: 0 } as unknown as Audiobook

async function openModal(book: Audiobook, initialFileIds?: number[]) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useLibraryStore().audiobooks = [book, target]
  const wrapper = mount(TransferFilesModal, {
    props: { visible: false, audiobook: book, initialQuery: 'Warbreaker', initialFileIds },
    global: { plugins: [pinia] },
  })
  await wrapper.setProps({ visible: true })
  await flushPromises()
  await wrapper.find('input[type="radio"]').setValue(true)
  return wrapper
}

describe('TransferFilesModal', () => {
  beforeEach(() => {
    transferAudiobookFiles.mockReset()
    transferAudiobookFiles.mockResolvedValue({
      message: 'Moved',
      sourceId: 1,
      targetId: 2,
      transferred: 2,
      physicallyMoved: 2,
      warnings: [],
    })
  })

  it('names every file when all displayed files are checked', async () => {
    const wrapper = await openModal(source)

    await wrapper.find('button.btn-primary').trigger('click')
    await flushPromises()

    expect(transferAudiobookFiles).toHaveBeenCalledWith(1, 2, [11, 12])
  })

  it('sends only the file it showed when the source gained a file since it opened', async () => {
    // The dialog was opened for one file and that file is the only one it lists.
    const stale = { ...source, files: [source.files![0]] } as unknown as Audiobook
    const wrapper = await openModal(stale)
    expect(wrapper.find('button.btn-primary').text()).toContain('Move 1 file(s)')

    await wrapper.find('button.btn-primary').trigger('click')
    await flushPromises()

    expect(transferAudiobookFiles).toHaveBeenCalledWith(1, 2, [11])
  })

  it('sends the checked subset', async () => {
    const wrapper = await openModal(source, [12])

    await wrapper.find('button.btn-primary').trigger('click')
    await flushPromises()

    expect(transferAudiobookFiles).toHaveBeenCalledWith(1, 2, [12])
  })
})
