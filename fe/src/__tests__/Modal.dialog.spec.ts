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
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import Modal from '@/components/feedback/Modal.vue'

describe('the modal dialog', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  // A script can only focus it with a tabindex: the last place a focus lost in the dialog can go
  it('can take the focus from a script, and is not a tab stop of its own', () => {
    mount(Modal, { props: { visible: true }, attachTo: document.body })

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!
    dialog.focus()

    expect(dialog.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(dialog)
  })
})
