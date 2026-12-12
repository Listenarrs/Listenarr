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
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import LibraryImportCancelJoinedModal from '@/components/domain/audiobook/LibraryImportCancelJoinedModal.vue'

describe('LibraryImportCancelJoinedModal', () => {
  // Canceling stops the scan for the other browser too: the cancel is the danger action, apart
  // from closing
  it('cancels the scan only on its danger action, and closes otherwise', async () => {
    const wrapper = mount(LibraryImportCancelJoinedModal, {
      global: { stubs: { teleport: true } },
    })
    // Looked up again for each click: the footer's own buttons are re-drawn when the modal settles
    const cancelScan = () => wrapper.get('.modal-footer .btn-danger')
    const close = () =>
      wrapper.findAll('.modal-footer button').find((button) => !button.classes('btn-danger'))!

    await close().trigger('click')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    await cancelScan().trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('confirm')).toHaveLength(1)
  })
})
