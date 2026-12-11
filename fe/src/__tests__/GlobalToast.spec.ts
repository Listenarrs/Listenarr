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
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import GlobalToast from '@/components/ui/GlobalToast.vue'
import { useToast } from '@/services/toastService'

describe('GlobalToast', () => {
  let wrapper: VueWrapper | undefined
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    useToast().toasts.splice(0)
  })

  async function mountToasts() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/library-import', name: 'library-import', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()
    wrapper = mount(GlobalToast, { global: { plugins: [router] } })
    return { wrapper, router }
  }

  it('offers the link of a toast that has one, which opens its page and dismisses the toast', async () => {
    const link = {
      label: 'Review the scan',
      to: { name: 'library-import', query: { rootFolder: '7' } },
    }
    useToast().warning('Library Import', 'A scan needs your attention', 0, link)
    const { wrapper: toasts, router } = await mountToasts()

    const anchor = toasts.get('[data-testid="toast-link"]')
    expect(anchor.text()).toBe('Review the scan')
    await anchor.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/library-import?rootFolder=7')
    expect(useToast().toasts).toHaveLength(0)
  })

  it('shows no link on a toast without one', async () => {
    useToast().info('Saved', 'Done', 0)
    const { wrapper: toasts } = await mountToasts()

    expect(toasts.find('[data-testid="toast-link"]').exists()).toBe(false)
  })
})
