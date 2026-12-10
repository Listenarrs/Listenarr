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
  it('says the scan was started from another browser, and asks before canceling it', async () => {
    const wrapper = mount(LibraryImportCancelJoinedModal, {
      global: { stubs: { teleport: true } },
    })

    expect(wrapper.text()).toContain('started from another browser')
    expect(wrapper.text()).toContain('another user')
    const [close, cancelScan] = wrapper.findAll('.modal-footer button')
    expect(cancelScan!.text()).toBe('Cancel the scan')
    expect(cancelScan!.classes()).toContain('btn-danger')
    expect(close!.text()).toBe('Close')

    await close!.trigger('click')
    await cancelScan!.trigger('click')

    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.emitted('confirm')).toHaveLength(1)
  })
})
