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
import { PhGear } from '@phosphor-icons/vue'
import HeaderMenu from '@/components/ui/HeaderMenu.vue'

// The bell and the cog open a list of notes, jobs and links: a disclosure, not an application menu
// (no arrow keys, no menu items)

describe('HeaderMenu as a disclosure', () => {
  let wrapper: VueWrapper | undefined
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
  })

  async function mountMenu() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }],
    })
    await router.push('/')
    await router.isReady()
    wrapper = mount(HeaderMenu, {
      props: {
        label: 'Jobs',
        icon: PhGear,
        items: [{ id: 'a', title: 'A scan', message: 'Library Import', icon: 'ph ph-gear' }],
        footer: { to: '/', label: 'View jobs' },
        emptyText: 'No jobs',
      },
      global: { plugins: [router] },
      attachTo: document.body,
    })
    return wrapper
  }
  const toggle = (w: VueWrapper) => w.get('.nav-btn')

  it('is no menu: no menu role, no popup, and the button says what it opens', async () => {
    const w = await mountMenu()
    expect(toggle(w).attributes('aria-haspopup')).toBeUndefined()
    expect(toggle(w).attributes('aria-expanded')).toBe('false')
    expect(toggle(w).attributes('aria-controls')).toBeUndefined()

    await toggle(w).trigger('click')

    const dropdown = w.get('.notification-dropdown')
    expect(dropdown.attributes('role')).toBeUndefined()
    expect(w.find('[role="menu"]').exists()).toBe(false)
    expect(toggle(w).attributes('aria-expanded')).toBe('true')
    expect(toggle(w).attributes('aria-controls')).toBe(dropdown.attributes('id'))
  })

  it('closes on Escape and gives the focus back to its button', async () => {
    const w = await mountMenu()
    await toggle(w).trigger('click')
    const link = w.get('.view-all-link')
    ;(link.element as HTMLElement).focus()

    await link.trigger('keydown', { key: 'Escape' })
    await flushPromises()

    expect(w.find('.notification-dropdown').exists()).toBe(false)
    expect(toggle(w).attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle(w).element)
  })

  it('leaves Escape alone while it is closed', async () => {
    const w = await mountMenu()
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()

    expect(document.activeElement).toBe(outside)
    outside.remove()
    expect(w.find('.notification-dropdown').exists()).toBe(false)
  })

  it('does not take the focus back when a click elsewhere closes it', async () => {
    const w = await mountMenu()
    await toggle(w).trigger('click')
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()

    outside.click()
    await flushPromises()

    expect(w.find('.notification-dropdown').exists()).toBe(false)
    expect(document.activeElement).toBe(outside)
    outside.remove()
  })
})
