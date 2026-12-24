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
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'

const service = vi.hoisted(() => ({
  status: null as unknown as { outOfSync: boolean; trying: unknown },
  syncNow: vi.fn(),
}))
vi.mock('@/services/jobEvents', () => ({ getJobEventService: () => service }))

import JobEventsSyncMessage from '@/components/ui/JobEventsSyncMessage.vue'

describe('the sync message of the tab', () => {
  it('shows the message when the tab is out of sync, and goes away when it syncs again', async () => {
    service.status = reactive({ outOfSync: false, trying: null })
    const message = mount(JobEventsSyncMessage)
    expect(message.find('[role="alert"]').exists()).toBe(false)

    service.status.outOfSync = true
    await message.vm.$nextTick()
    expect(message.find('[role="alert"]').exists()).toBe(true)

    service.status.outOfSync = false
    await message.vm.$nextTick()
    expect(message.find('[role="alert"]').exists()).toBe(false)
  })

  it('asks the service for a new series of tries when Sync now is pressed', async () => {
    service.status = reactive({ outOfSync: true, trying: null })
    const message = mount(JobEventsSyncMessage)

    await message.get('button').trigger('click')

    expect(service.syncNow).toHaveBeenCalledOnce()
  })

  it('counts the next try down from the moment it is told', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    service.status = reactive({
      outOfSync: true,
      trying: { attempt: 2, of: 5, nextTryAt: 14_000 },
    })
    const message = mount(JobEventsSyncMessage)

    expect(message.get('[data-testid="sync-next-try"]').attributes('style')).toContain(
      'animation-duration: 4000ms',
    )
    vi.useRealTimers()
  })

  // The app offsets the page by the banner's height, which wraps on a narrow screen
  it('tells the app how high the banner is', async () => {
    service.status = reactive({ outOfSync: true, trying: null })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => 52)

    const message = mount(JobEventsSyncMessage)
    await flushPromises()

    expect(message.emitted('height')).toEqual([[52]])
    vi.restoreAllMocks()
  })
})
