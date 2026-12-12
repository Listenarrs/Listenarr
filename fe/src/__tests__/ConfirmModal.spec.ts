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
import { afterEach, describe, it, expect } from 'vitest'
import { ConfirmModal, ModalFooter } from '@/components/feedback'

describe('ConfirmModal', () => {
  it('renders message and emits confirm', async () => {
    const wrapper = mount(ConfirmModal, {
      props: { visible: true, message: 'Are you sure?', confirmLabel: 'Yes' },
    })
    // Modal content is teleported to document.body; assert message there
    expect(document.body.textContent).toContain('Are you sure?')
    // find save/confirm button rendered by teleport (in document.body)
    const btn = document.querySelector('button.btn-primary') as HTMLButtonElement | null
    expect(btn).not.toBeNull()
    btn!.click()
    // Modal emits 'confirm' on save
    expect(wrapper.emitted()).toHaveProperty('confirm')
    wrapper.unmount()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('shows a confirm that destroys something as a danger action', () => {
    const wrapper = mount(ConfirmModal, {
      props: { visible: true, confirmLabel: 'Cancel it', danger: true },
    })

    const confirm = document.querySelector('.modal-footer-actions button') as HTMLButtonElement
    expect(confirm.classList).toContain('btn-danger')
    expect(confirm.classList).not.toContain('btn-primary')
    wrapper.unmount()
  })

  // Busy confirming (a search, a delete): not "Saving...", which only fits a save
  it('says it is working while it confirms', () => {
    const wrapper = mount(ConfirmModal, {
      props: { visible: true, confirmLabel: 'Search all', confirming: true },
    })

    const confirm = document.querySelector('.modal-footer-actions button') as HTMLButtonElement
    expect(confirm.textContent).toContain('Working...')
    expect(confirm.disabled).toBe(true)
    wrapper.unmount()
  })

  // The footer's own buttons carry its phone layout (full width at 480 px and under): a button
  // rebuilt in its slot does not
  it('leaves the buttons to ModalFooter', () => {
    const wrapper = mount(ConfirmModal, {
      props: {
        visible: true,
        confirmLabel: 'Cancel it',
        cancelLabel: 'Keep',
        danger: true,
        confirming: true,
      },
    })

    expect(wrapper.findComponent(ModalFooter).props()).toMatchObject({
      showCancel: true,
      showSave: true,
      saving: true,
      saveDanger: true,
      cancelLabel: 'Keep',
      saveLabel: 'Cancel it',
      saveLabelLoading: 'Working...',
    })
    wrapper.unmount()
  })
})
