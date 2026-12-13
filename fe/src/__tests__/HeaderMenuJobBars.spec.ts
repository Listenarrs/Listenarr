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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { PhGear } from '@phosphor-icons/vue'
import HeaderMenu from '@/components/ui/HeaderMenu.vue'
import { toMenuItem } from '@/utils/jobDisplay'
import { resultsReveal } from '@/utils/resultsReveal'
import type { JobEntry } from '@/stores/jobs'
import type { HeaderMenuItem } from '@/types/headerMenu'

function job(overrides: Partial<JobEntry> = {}): JobEntry {
  return {
    id: 'library-import-scan-1',
    kind: 'library-import-scan',
    title: 'Scan of Audiobooks A',
    description: 'Scan root dir: /media/audiobooks',
    message: 'Library Import · started at 10:40',
    status: 'running',
    active: true,
    cancelable: true,
    stale: false,
    origin: 'joined',
    icon: 'ph ph-folder-open',
    ...overrides,
  }
}

const ended = { active: false, cancelable: false }
const FINISHED: Partial<JobEntry> = {
  title: 'Scan of Audiobooks A finished',
  message: '3 unmatched books · Library Import',
  status: 'done',
  ...ended,
}

function showTab(visible: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible })
}

let readKeyCount = 0

describe('HeaderMenu job bars, legend and reveal', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    resultsReveal.holdMs = 300
    resultsReveal.fadeMs = 200
    showTab(true)
    sessionStorage.clear()
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.useRealTimers()
    resultsReveal.holdMs = 0
    resultsReveal.fadeMs = 0
    showTab(true)
  })

  async function mountMenu(items: HeaderMenuItem[], extra: Record<string, unknown> = {}) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: { template: '<div />' } },
        { path: '/jobs', name: 'jobs', component: { template: '<div />' } },
      ],
    })
    await router.push('/')
    await router.isReady()
    wrapper = mount(HeaderMenu, {
      props: {
        label: 'Jobs',
        icon: PhGear,
        items,
        readStorageKey: `listenarr.test.read-bars-${++readKeyCount}`,
        footer: { to: { name: 'jobs' }, label: 'View jobs' },
        emptyText: 'No jobs',
        showJobLegend: true,
        ...extra,
      },
      global: { plugins: [router] },
      attachTo: document.body,
    })
    return wrapper
  }

  const open = (w: VueWrapper) => w.find('.nav-btn').trigger('click')
  const line = (w: VueWrapper) => w.find('[data-testid="job-change-line"]')
  async function setJobs(w: VueWrapper, jobs: JobEntry[]) {
    await w.setProps({ items: jobs.map(toMenuItem) })
  }

  it('draws the bar of a job under its item, and none under another item', async () => {
    const w = await mountMenu([
      toMenuItem(job()),
      toMenuItem(job({ id: 'move', kind: 'move', title: 'Moving Dune', progress: 42 })),
      { id: 'download', title: 'Downloaded', message: 'A book' },
    ])
    await open(w)

    const [scan, move, download] = w.findAll('.notification-item')
    expect(scan!.get('[role="progressbar"]').attributes('aria-label')).toBe(
      'Scan of Audiobooks A: running',
    )
    expect(scan!.get('.status-bar').attributes('data-tone')).toBe('progress')
    expect(move!.get('.status-bar-fill').attributes('style')).toContain('width: 42%')
    // The bar says the percentage: no second bar
    expect(move!.find('.progress-fill').exists()).toBe(false)
    expect(download!.find('[role="progressbar"]').exists()).toBe(false)
    // The tag line stays under the title for now
    expect(scan!.get('[data-testid="origin-tag"]').text()).toBe('Joined')
  })

  it('shows the legend, compact, at the bottom of the dropdown, for the jobs menu only', async () => {
    const w = await mountMenu([toMenuItem(job())])
    await open(w)

    const legend = w.get('[data-testid="jobs-legend"]')
    expect(legend.classes()).toContain('job-legend--compact')
    expect(legend.findAll('li').map((entry) => entry.text())).toEqual([
      'Waiting',
      'Running',
      'Done',
      'Failed',
      'Canceled',
      'Stale',
    ])
    // Below the list, above the footer link
    const dropdown = w.get('.notification-dropdown').element
    const order = [...dropdown.children].map((child) => child.className)
    expect(order.indexOf('notification-list')).toBeLessThan(
      order.findIndex((name) => name.includes('job-legend')),
    )
    expect(order.findIndex((name) => name.includes('job-legend'))).toBeLessThan(
      order.indexOf('dropdown-footer'),
    )
  })

  it('has no legend in a menu that is not the jobs', async () => {
    const w = await mountMenu([{ id: 'download', title: 'Downloaded', message: 'A book' }], {
      showJobLegend: false,
    })
    await open(w)

    expect(w.find('[data-testid="jobs-legend"]').exists()).toBe(false)
  })

  it('reveals an item changing state while the user watches the open dropdown', async () => {
    const w = await mountMenu([toMenuItem(job())])
    await open(w)
    expect(line(w).exists()).toBe(false)

    await setJobs(w, [job(FINISHED)])

    expect(line(w).text()).toBe('Scan of Audiobooks A finished: 3 unmatched books')
    expect(w.get('.notification-item').classes()).toContain('notification-item--revealing')
    await vi.advanceTimersByTimeAsync(resultsReveal.holdMs + resultsReveal.fadeMs)
    expect(line(w).exists()).toBe(false)
  })

  it('shows none for what changed while the dropdown was closed, nor when it opens', async () => {
    const w = await mountMenu([toMenuItem(job())])

    await setJobs(w, [job(FINISHED)])
    await open(w)

    expect(line(w).exists()).toBe(false)
  })

  it('shows none in a hidden tab', async () => {
    const w = await mountMenu([toMenuItem(job())])
    await open(w)
    showTab(false)

    await setJobs(w, [job(FINISHED)])

    expect(line(w).exists()).toBe(false)
  })
})
