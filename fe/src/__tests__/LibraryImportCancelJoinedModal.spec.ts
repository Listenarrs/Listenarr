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
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { PhCheck, PhStop } from '@phosphor-icons/vue'
import LibraryImportCancelJoinedModal from '@/components/domain/audiobook/LibraryImportCancelJoinedModal.vue'

describe('LibraryImportCancelJoinedModal', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  // A red button that stops a scan started elsewhere: a stop icon, not the check of a confirmation
  it('stops the scan with a red button that has a stop icon', () => {
    const wrapper = mount(LibraryImportCancelJoinedModal)

    const confirm = document.querySelector('.modal-footer-actions button') as HTMLButtonElement
    expect(confirm.textContent).toContain('Cancel the scan')
    expect(confirm.classList).toContain('btn-danger')
    expect(wrapper.findComponent(PhStop).exists()).toBe(true)
    expect(wrapper.findComponent(PhCheck).exists()).toBe(false)
    wrapper.unmount()
  })
})
