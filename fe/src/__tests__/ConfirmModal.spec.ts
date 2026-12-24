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
import { reasonShown } from './support/reasonShown'
import { mount } from '@vue/test-utils'
import { afterEach, describe, it, expect } from 'vitest'
import { ConfirmModal } from '@/components/feedback'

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

  it('disables both its buttons, each behind a tab stop that says why, while the caller says to wait', () => {
    const wrapper = mount(ConfirmModal, {
      props: { visible: true, disabled: true, disabledReason: 'Showing what the scan found' },
    })

    const buttons = [...document.querySelectorAll('.modal-footer button')] as HTMLButtonElement[]
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      expect(button.disabled).toBe(true)
      expect(reasonShown({ element: button.parentElement! })).toBe('Showing what the scan found')
      expect(button.parentElement!.tabIndex).toBe(0)
    }
    wrapper.unmount()
  })

  it('keeps its buttons enabled for a caller that never says to wait', () => {
    const wrapper = mount(ConfirmModal, { props: { visible: true } })

    const buttons = [...document.querySelectorAll('.modal-footer button')] as HTMLButtonElement[]
    expect(buttons.every((button) => !button.disabled && button.title === '')).toBe(true)
    wrapper.unmount()
  })
})
