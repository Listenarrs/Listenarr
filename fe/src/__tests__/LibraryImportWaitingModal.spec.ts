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
import LibraryImportWaitingModal from '@/components/domain/audiobook/LibraryImportWaitingModal.vue'
import { formatClockTime } from '@/utils/jobDisplay'

const STARTED_AT = '2026-10-21T10:30:00Z'

function mountModal(reason: 'joined' | 'queued') {
  return mount(LibraryImportWaitingModal, {
    props: { reason, otherFolder: '/srv/other', otherStartedAt: STARTED_AT },
    global: { stubs: { teleport: true } },
  })
}

describe('LibraryImportWaitingModal', () => {
  it('tells a joined scan that another browser is scanning the folder, and offers to follow it', async () => {
    const wrapper = mountModal('joined')

    expect(wrapper.get('h2, h3').text()).toBe('Another browser is already scanning this folder')
    expect(wrapper.text()).toContain('/srv/other')
    expect(wrapper.text()).toContain(formatClockTime(STARTED_AT))
    expect(wrapper.get('[data-testid="waiting-decide"]').text()).toBe('Follow it')
    expect(wrapper.get('[data-testid="waiting-cancel"]').text()).toBe('Cancel my scan')

    await wrapper.get('[data-testid="waiting-decide"]').trigger('click')
    expect(wrapper.emitted('decide')).toHaveLength(1)
    expect(wrapper.emitted('cancel-scan')).toBeUndefined()
  })

  it('tells a queued scan that it starts after the other one, and offers to wait', async () => {
    const wrapper = mountModal('queued')

    expect(wrapper.get('h2, h3').text()).toBe('Another scan is running: yours starts after it')
    expect(wrapper.get('[data-testid="waiting-decide"]').text()).toBe('Wait')
    expect(wrapper.get('[data-testid="waiting-cancel"]').text()).toBe('Cancel my scan')
  })

  it('cancels the scan only on Cancel my scan', async () => {
    const wrapper = mountModal('queued')

    await wrapper.get('[data-testid="waiting-cancel"]').trigger('click')

    expect(wrapper.emitted('cancel-scan')).toHaveLength(1)
    expect(wrapper.emitted('decide')).toBeUndefined()
  })

  // Closing is no choice: the scan goes on waiting for it, nothing is canceled by a stray click
  it('answers nothing when it is closed, by its header or the Escape key', async () => {
    const wrapper = mountModal('joined')

    await wrapper.find('.close-btn').trigger('click')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('cancel-scan')).toBeUndefined()
    expect(wrapper.emitted('decide')).toBeUndefined()
  })
})
