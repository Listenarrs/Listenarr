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
import { PhCheck, PhStop } from '@phosphor-icons/vue'
import { ModalFooter } from '@/components/feedback'

describe('ModalFooter', () => {
  it('shows its save button as a primary action by default', () => {
    const wrapper = mount(ModalFooter, { props: { showSave: true } })

    const save = wrapper.get('.modal-footer-actions button')
    expect(save.classes()).toContain('btn-primary')
    expect(save.classes()).not.toContain('btn-danger')
  })

  // A save that destroys or stops something (remove, cancel a scan) is red
  it('shows its save button as a danger action when asked', () => {
    const wrapper = mount(ModalFooter, {
      props: { showSave: true, saveDanger: true },
    })

    const save = wrapper.get('.modal-footer-actions button')
    expect(save.classes()).toContain('btn-danger')
    expect(save.classes()).not.toContain('btn-primary')
  })

  // A red "Cancel the scan" with a check mark reads as a confirmation: the caller picks the icon
  it('shows the save icon it is given in place of the check', () => {
    const wrapper = mount(ModalFooter, {
      props: { showSave: true, saveDanger: true, saveIcon: PhStop },
    })

    expect(wrapper.findComponent(PhStop).exists()).toBe(true)
    expect(wrapper.findComponent(PhCheck).exists()).toBe(false)
  })

  it('shows a check on its save button by default', () => {
    const wrapper = mount(ModalFooter, { props: { showSave: true } })

    expect(wrapper.findComponent(PhCheck).exists()).toBe(true)
  })
})
