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
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { PhGear } from '@phosphor-icons/vue'
import HeaderMenu from '@/components/ui/HeaderMenu.vue'
import { useMenuReadState } from '@/composables/useMenuReadState'
import type { HeaderMenuItem } from '@/types/headerMenu'

// One read state per key for the whole page: each test reads under a key of its own
let readKeyCount = 0
let readKey = ''

function item(overrides: Partial<HeaderMenuItem> = {}): HeaderMenuItem {
  return {
    id: 'job-1',
    title: 'Scanning A for unmatched files',
    message: 'Library Import',
    icon: 'ph ph-folder-open',
    active: true,
    spinner: true,
    ...overrides,
  }
}

describe('HeaderMenu', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    sessionStorage.clear()
    readKey = `listenarr.test.read-${++readKeyCount}`
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
  })

  async function mountMenu(items: HeaderMenuItem[], extra: Record<string, unknown> = {}) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/jobs', name: 'jobs', component: { template: '<div />' } },
        { path: '/library-import', name: 'library-import', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()
    wrapper = mount(HeaderMenu, {
      props: {
        label: 'Jobs',
        icon: PhGear,
        items,
        readStorageKey: readKey,
        footer: { to: { name: 'jobs' }, label: 'View jobs' },
        emptyText: 'No jobs',
        ...extra,
      },
      global: { plugins: [router] },
      attachTo: document.body,
    })
    return { wrapper, router }
  }

  const open = (w: VueWrapper) => w.find('.nav-btn').trigger('click')
  const badge = (w: VueWrapper) => {
    const element = w.find('.notification-badge')
    return element.exists() ? element.text() : null
  }

  it('lists its items, with a spinner for a running one and no dismiss button', async () => {
    const { wrapper: w } = await mountMenu([
      item(),
      item({ id: 'job-2', title: 'Done', active: false, spinner: false }),
    ])
    await open(w)

    const rows = w.findAll('.notification-item')
    expect(w.find('.dropdown-header').text()).toContain('Jobs')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.find('.notif-icon .ph-spin').exists()).toBe(true)
    expect(rows[0]!.find('.dismiss-btn').exists()).toBe(false)
    expect(rows[1]!.find('.ph-spin').exists()).toBe(false)
    expect(rows[1]!.find('.dismiss-btn').exists()).toBe(true)
    // Each Dismiss says which item it dismisses, for a screen reader listing the buttons
    expect(rows[1]!.find('.dismiss-btn').attributes('aria-label')).toBe('Dismiss Done')
    // Each item says which it is, for a test to find one among items sharing a test id
    expect(rows.map((row) => row.attributes('data-item-id'))).toEqual(['job-1', 'job-2'])
  })

  it('shows the tag of an item under its title, and in the accessible names', async () => {
    const { wrapper: w } = await mountMenu([
      item({ tag: 'Joined', dismissible: true, to: { name: 'library-import' } }),
      item({ id: 'job-2', title: 'Own scan' }),
    ])
    await open(w)

    const [tagged, plain] = w.findAll('.notification-item')
    expect(tagged!.get('[data-testid="origin-tag"]').text()).toBe('Joined')
    expect(tagged!.get('a.notif-title').attributes('aria-label')).toBe(
      'Scanning A for unmatched files, joined',
    )
    expect(tagged!.get('.dismiss-btn').attributes('aria-label')).toBe(
      'Dismiss Scanning A for unmatched files, joined',
    )
    expect(plain!.find('[data-testid="origin-tag"]').exists()).toBe(false)
  })

  it('lets a running item be dismissed when it says so', async () => {
    const { wrapper: w } = await mountMenu([item({ dismissible: true })])
    await open(w)

    await w.find('.dismiss-btn').trigger('click')

    expect(w.emitted('dismiss')).toEqual([['job-1']])
  })

  it('shows a progress bar for an item with a percentage', async () => {
    const { wrapper: w } = await mountMenu([
      item({ spinner: false, progress: 42, showProgressPercentage: true }),
    ])
    await open(w)

    expect(w.find('.progress-fill').exists()).toBe(true)
    expect(w.text()).toContain('42%')
  })

  it('leads to where the item was started from, and closes', async () => {
    const { wrapper: w, router } = await mountMenu([
      item({ to: { name: 'library-import', query: { rootFolder: '7' } } }),
    ])
    await open(w)

    await w.find('a.notif-title').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/library-import?rootFolder=7')
    expect(w.find('.notification-dropdown').exists()).toBe(false)
  })

  it('asks to dismiss an item and to clear the list', async () => {
    const { wrapper: w } = await mountMenu([item({ active: false, spinner: false })])
    await open(w)

    await w.find('.dismiss-btn').trigger('click')
    await w.find('.clear-btn').trigger('click')

    expect(w.emitted('dismiss')).toEqual([['job-1']])
    expect(w.emitted('clear')).toHaveLength(1)
  })

  it('shows its empty text and its footer link', async () => {
    const { wrapper: w, router } = await mountMenu([])
    await open(w)

    expect(w.find('.notification-empty').text()).toBe('No jobs')
    await w.find('.view-all-link').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('jobs')
    expect(w.find('.notification-dropdown').exists()).toBe(false)
  })

  it('closes on a click outside', async () => {
    const { wrapper: w } = await mountMenu([item()])
    await open(w)

    document.body.click()
    await w.vm.$nextTick()

    expect(w.find('.notification-dropdown').exists()).toBe(false)
  })

  it('spins its icon when asked (a job is running)', async () => {
    const { wrapper: w } = await mountMenu([item()], { iconSpinning: true })
    expect(w.find('.nav-btn .header-menu-icon').classes()).toContain('ph-spin')

    await w.setProps({ iconSpinning: false })
    expect(w.find('.nav-btn .header-menu-icon').classes()).not.toContain('ph-spin')
  })

  describe('sections', () => {
    const sections = (items: Record<string, HeaderMenuItem[]>) =>
      Object.entries(items).map(([label, sectionItems]) => ({
        id: label,
        label,
        items: sectionItems,
      }))

    it('lists its items under a header per section, without empty sections', async () => {
      const { wrapper: w } = await mountMenu([], {
        sections: sections({
          'In progress': [item()],
          Finished: [],
          Stale: [item({ id: 'job-old', title: 'Scan of A finished', active: false })],
        }),
      })
      await open(w)

      expect(w.findAll('.notification-section-header').map((header) => header.text())).toEqual([
        'In progress',
        'Stale',
      ])
      expect(w.findAll('.notification-item')).toHaveLength(2)
      expect(w.find('.notification-empty').exists()).toBe(false)
    })

    // A screen reader says the header with the list it names, and items outside any list are not
    // lost among list items without a list
    it('names the list of each section by its header, the items belonging to it', async () => {
      const { wrapper: w } = await mountMenu([], {
        sections: sections({
          'In progress': [item()],
          Stale: [item({ id: 'job-old', title: 'Scan of A finished', active: false })],
        }),
      })
      await open(w)

      const lists = w.findAll('ul.notification-section-list')
      expect(lists).toHaveLength(2)
      lists.forEach((list, index) => {
        const header = w.get(`#${list.attributes('aria-labelledby')}`)
        expect(header.text()).toBe(['In progress', 'Stale'][index])
        expect(list.findAll('.notification-item')).toHaveLength(1)
      })
      expect(w.find('li[role="presentation"]').exists()).toBe(false)
    })

    it('keeps a flat list flat', async () => {
      const { wrapper: w } = await mountMenu([item()])
      await open(w)

      expect(w.find('.notification-section-list').exists()).toBe(false)
      expect(w.findAll('.notification-list > .notification-item')).toHaveLength(1)
    })

    it('says it is empty when every section is', async () => {
      const { wrapper: w } = await mountMenu([], { sections: sections({ Finished: [] }) })
      await open(w)

      expect(w.find('.notification-empty').text()).toBe('No jobs')
    })
  })

  // Without a read key (the bell, as on canary): every item listed counts, opened or not
  describe('without a read key', () => {
    it('counts every item it lists, and opening it reads nothing', async () => {
      const { wrapper: w } = await mountMenu(
        [item(), item({ id: 'job-2', title: 'Other', active: false })],
        { readStorageKey: undefined },
      )
      expect(badge(w)).toBe('2')
      expect(w.find('.nav-btn').attributes('aria-label')).toBe('Jobs, 2')

      await open(w)
      await open(w)

      expect(badge(w)).toBe('2')
      expect(sessionStorage.length).toBe(0)
    })
  })

  describe('unread count', () => {
    it('does not count an item that asks not to be', async () => {
      const { wrapper: w } = await mountMenu([
        item(),
        item({ id: 'job-stale', active: false, countsAsUnread: false }),
      ])
      expect(badge(w)).toBe('1')

      await w.setProps({ items: [item({ id: 'job-stale', active: false, countsAsUnread: false })] })
      expect(badge(w)).toBeNull()
    })

    it('counts the items of its sections', async () => {
      const { wrapper: w } = await mountMenu([], {
        sections: [
          { id: 'a', label: 'In progress', items: [item()] },
          { id: 'b', label: 'Finished', items: [item({ id: 'job-2', active: false })] },
        ],
      })
      expect(badge(w)).toBe('2')

      await open(w)
      expect(badge(w)).toBeNull()
    })

    it('counts unread items, and opening reads them', async () => {
      const { wrapper: w } = await mountMenu([item(), item({ id: 'job-2' })])
      expect(badge(w)).toBe('2')

      await open(w)

      expect(badge(w)).toBeNull()
    })

    // The Jobs page reads the same jobs: what it marks read leaves the count
    it('drops the count when another user of its key marks the items read', async () => {
      const items = [item(), item({ id: 'job-2' })]
      const { wrapper: w } = await mountMenu(items)
      expect(badge(w)).toBe('2')

      useMenuReadState(readKey).markRead(items)
      await w.vm.$nextTick()

      expect(badge(w)).toBeNull()
    })

    // The badge is not read out: the button name says the count
    it('says its unread count in its name', async () => {
      const { wrapper: w } = await mountMenu([item(), item({ id: 'job-2' })])
      expect(w.find('.nav-btn').attributes('aria-label')).toBe('Jobs, 2 unread')

      await open(w)

      expect(w.find('.nav-btn').attributes('aria-label')).toBe('Jobs')
    })

    it('counts an item again when its title changes, not when only its message does', async () => {
      const { wrapper: w } = await mountMenu([item()])
      await open(w)
      await open(w)

      await w.setProps({ items: [item({ message: 'started at 10:41' })] })
      expect(badge(w)).toBeNull()

      await w.setProps({ items: [item({ title: 'Scan of A finished', active: false })] })
      expect(badge(w)).toBe('1')
    })

    it('counts an item again when its read key changes, whatever its title', async () => {
      const { wrapper: w } = await mountMenu([item({ readKey: 'job-1:current' })])
      await open(w)
      await open(w)
      expect(badge(w)).toBeNull()

      await w.setProps({ items: [item({ readKey: 'job-1:stale' })] })

      expect(badge(w)).toBe('1')
    })

    it('reads what arrives while it is open', async () => {
      const { wrapper: w } = await mountMenu([])
      await open(w)

      await w.setProps({ items: [item()] })
      await w.vm.$nextTick()
      await open(w)

      expect(badge(w)).toBeNull()
    })

    it('remembers what was read for the browser session, under its own key', async () => {
      const first = await mountMenu([item()])
      await open(first.wrapper)
      first.wrapper.unmount()

      const { wrapper: same } = await mountMenu([item()])
      expect(badge(same)).toBeNull()
      same.unmount()

      const { wrapper: other } = await mountMenu([item()], { readStorageKey: 'listenarr.other' })
      expect(badge(other)).toBe('1')
    })
  })
})
