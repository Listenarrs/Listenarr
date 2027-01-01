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
import RemoveFromQueueModal from '@/components/domain/activity/RemoveFromQueueModal.vue'

const queueItem = { title: 'Dune', downloadClient: 'qBittorrent', progress: 42 }

function mountModal(props: Record<string, unknown> = {}) {
  return mount(RemoveFromQueueModal, {
    props: {
      visible: true,
      queueItem,
      title: 'Dune',
      clientHasQueueEntry: true,
      removing: false,
      ...props,
    },
    global: { stubs: { teleport: true } },
  })
}

const button = (wrapper: ReturnType<typeof mountModal>, label: string) =>
  wrapper.findAll('button').find((candidate) => candidate.text() === label)

describe('RemoveFromQueueModal', () => {
  it('shows the download and what removing it does, on the shared modal', () => {
    const wrapper = mountModal()

    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Remove from Queue')
    expect(wrapper.text()).toContain('Are you sure you want to remove this download?')
    expect(wrapper.text()).toContain('Dune')
    expect(wrapper.text()).toContain('qBittorrent')
    expect(wrapper.text()).toContain('42.0% complete')
    expect(wrapper.text()).toContain('This will remove the download from your download client.')
    expect(button(wrapper, 'Remove')!.classes()).toContain('btn-danger')
  })

  it('asks the same before the client was checked', () => {
    const wrapper = mountModal({ clientHasQueueEntry: null })

    expect(wrapper.text()).toContain('Are you sure you want to remove this download?')
    expect(button(wrapper, 'Remove')).toBeDefined()
  })

  it('offers to remove the Listenarr record only when its client no longer has it', () => {
    const wrapper = mountModal({ clientHasQueueEntry: false })

    expect(wrapper.text()).toContain(
      "This download was not found in the selected download client's queue.",
    )
    expect(wrapper.text()).toContain('Removing it here will only delete the Listenarr record')
    expect(button(wrapper, 'Remove from Listenarr')).toBeDefined()
  })

  it('says it is removing, and lets nothing be clicked twice', () => {
    const wrapper = mountModal({ removing: true })

    expect(button(wrapper, 'Removing...')!.attributes('disabled')).toBeDefined()
  })

  it('asks to confirm or to cancel', async () => {
    const wrapper = mountModal()

    await button(wrapper, 'Remove')!.trigger('click')
    await button(wrapper, 'Cancel')!.trigger('click')

    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  it('shows nothing when hidden', () => {
    const wrapper = mountModal({ visible: false })

    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })
})
