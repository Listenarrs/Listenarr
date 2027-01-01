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
import { flushPromises, mount } from '@vue/test-utils'
import LibraryImportWaitingModal from '@/components/domain/audiobook/LibraryImportWaitingModal.vue'
import { formatClockTime } from '@/utils/jobDisplay'

const STARTED_AT = '2026-10-21T10:30:00Z'

function mountModal() {
  return mount(LibraryImportWaitingModal, {
    props: { otherFolder: '/srv/other', otherStartedAt: STARTED_AT },
    global: { stubs: { teleport: true } },
  })
}

describe('LibraryImportWaitingModal', () => {
  it('tells a queued scan that it starts after the other one, and offers to queue it', async () => {
    const wrapper = mountModal()

    expect(wrapper.get('h2, h3').text()).toBe('Another scan is running: yours starts after it')
    expect(wrapper.text()).toContain('/srv/other')
    expect(wrapper.text()).toContain(formatClockTime(STARTED_AT))
    expect(wrapper.get('[data-testid="waiting-decide"]').text()).toBe('Queue my scan')
    expect(wrapper.get('[data-testid="waiting-cancel"]').text()).toBe('Cancel my scan')

    await wrapper.get('[data-testid="waiting-decide"]').trigger('click')
    expect(wrapper.emitted('decide')).toHaveLength(1)
    expect(wrapper.emitted('cancel-scan')).toBeUndefined()
  })

  // The question is asked, so the keyboard and a screen reader start on its answer: Queue my scan
  // (Cancel is one Tab away, and Escape answers nothing)
  it('puts the focus on Queue my scan when it opens', async () => {
    const wrapper = mount(LibraryImportWaitingModal, {
      props: { otherFolder: '/srv/other', otherStartedAt: STARTED_AT },
      global: { stubs: { teleport: true } },
      attachTo: document.body,
    })
    await flushPromises()

    expect(document.activeElement).toBe(wrapper.get('[data-testid="waiting-decide"]').element)
    wrapper.unmount()
  })

  it('cancels the scan only on Cancel my scan', async () => {
    const wrapper = mountModal()

    await wrapper.get('[data-testid="waiting-cancel"]').trigger('click')

    expect(wrapper.emitted('cancel-scan')).toHaveLength(1)
    expect(wrapper.emitted('decide')).toBeUndefined()
  })

  // Closing is no choice: the scan goes on waiting for it, nothing is canceled by a stray click
  it('answers nothing when it is closed, by its header or the Escape key', async () => {
    const wrapper = mountModal()

    await wrapper.find('.close-btn').trigger('click')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('cancel-scan')).toBeUndefined()
    expect(wrapper.emitted('decide')).toBeUndefined()
  })
})
