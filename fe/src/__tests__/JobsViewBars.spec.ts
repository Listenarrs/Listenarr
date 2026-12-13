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
import { reactive } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { JobEntry } from '@/stores/jobs'

const jobsStore = reactive({
  jobs: [] as JobEntry[],
  notificationJobs: [] as JobEntry[],
  get staleJobIds() {
    return this.jobs.filter((jobEntry) => jobEntry.stale).map((jobEntry) => jobEntry.id)
  },
  dismiss: vi.fn(),
  cancel: vi.fn(async () => undefined),
  clearStaleJobs: vi.fn(),
  checkScanResults: vi.fn(),
})

vi.mock('@/stores/jobs', () => ({ useJobsStore: () => jobsStore }))

import JobsView from '@/views/system/JobsView.vue'

function job(overrides: Partial<JobEntry> = {}): JobEntry {
  return {
    id: 'library-import-scan-1',
    kind: 'library-import-scan',
    title: 'Scan of Audiobooks A',
    description: 'Scan root dir: /media/audiobooks',
    message: 'Library Import · started at 10:40',
    status: 'running',
    active: true,
    startedAt: '2026-08-08T10:40:00Z',
    cancelable: true,
    stale: false,
    origin: 'here',
    to: { name: 'library-import', query: { rootFolder: '7' } },
    icon: 'ph ph-folder-open',
    ...overrides,
  }
}

const ended = { active: false, cancelable: false }

describe('JobsView bars, legend and source', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    jobsStore.jobs = []
    sessionStorage.clear()
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
  })

  async function mountView() {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/jobs', name: 'jobs', component: JobsView },
        { path: '/library-import', name: 'library-import', component: { template: '<div />' } },
      ],
    })
    await router.push('/jobs')
    await router.isReady()
    wrapper = mount(JobsView, { global: { plugins: [router], stubs: { teleport: true } } })
    return wrapper
  }

  const rows = (w: VueWrapper) => w.findAll('[data-testid="job-row"]')

  it('draws a bar under each job line, in the colour of its state, named by it', async () => {
    jobsStore.jobs = [
      job({ id: 'run' }),
      job({ id: 'move', kind: 'move', title: 'Moving Dune', progress: 42, cancelable: false }),
      job({ id: 'done', status: 'done', ...ended }),
      job({ id: 'failed', status: 'failed', ...ended }),
      job({ id: 'canceled', status: 'canceled', ...ended }),
      job({ id: 'old', status: 'done', stale: true, ...ended }),
    ]
    const w = await mountView()

    const bars = rows(w).map((row) => row.get('[data-testid="job-bar"]'))
    expect(bars.map((bar) => bar.attributes('aria-label'))).toEqual([
      'Scan of Audiobooks A: running',
      'Moving Dune: running',
      'Scan of Audiobooks A: done',
      'Scan of Audiobooks A: failed',
      'Scan of Audiobooks A: canceled',
      'Scan of Audiobooks A: stale',
    ])
    expect(bars.map((bar) => bar.get('.status-bar').attributes('data-tone'))).toEqual([
      'progress',
      'progress',
      'success',
      'error',
      'warning',
      'idle',
    ])
    expect((bars[1]!.get('.status-bar-fill').element as HTMLElement).style.width).toBe('42%')
  })

  it('has no Progress, Status or Phase column, nor origin tags in the titles', async () => {
    jobsStore.jobs = [job({ origin: 'joined' }), job({ id: 'queued', status: 'queued' })]
    const w = await mountView()

    expect(w.findAll('.data-grid-header > div').map((cell) => cell.text())).toEqual([
      'Action',
      'Job',
      'Description',
      'Details',
      'Source',
      'Started',
      'Finished',
      'Duration',
      '',
    ])
    expect(w.find('.col-title [data-testid="origin-tag"]').exists()).toBe(false)
    expect(w.find('[data-testid="job-phase"]').exists()).toBe(false)
    expect(w.find('.status-badge').exists()).toBe(false)
    expect(rows(w)[0]!.get('.title-link').attributes('aria-label')).toBeUndefined()
  })

  it('keeps "Waiting for you" in the details of a job waiting for the user', async () => {
    jobsStore.jobs = [
      job({ status: 'waiting', message: 'Library Import · Waiting for you: the other scan' }),
    ]
    const w = await mountView()

    expect(rows(w)[0]!.get('.col-details').text()).toContain('Waiting for you')
  })

  it('shows the legend of the bars under the table, whatever the jobs', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()

    const legend = w.get('[data-testid="jobs-legend"]')
    expect(legend.findAll('li').map((entry) => entry.text())).toEqual([
      'Waiting',
      'Running',
      'Done',
      'Failed',
      'Canceled',
      'Stale',
    ])
    // Outside the table's scrolling area, so it stays in view
    expect(legend.element.closest('.data-grid')).toBeNull()
  })

  it('names where each job comes from in a Source column', async () => {
    jobsStore.jobs = [
      job({ id: 'own' }),
      job({ id: 'queued', status: 'queued' }),
      job({ id: 'joined', origin: 'joined' }),
      job({ id: 'seen', origin: 'elsewhere' }),
      job({ id: 'move', kind: 'move', origin: undefined, cancelable: false, progress: 3 }),
    ]
    const w = await mountView()

    // Each one in the grey tag, the shape the origin tags had in the titles
    for (const row of rows(w))
      expect(row.find('.col-source [data-testid="origin-tag"]').exists()).toBe(true)
    expect(rows(w).map((row) => row.get('.col-source').text())).toEqual([
      'This browser',
      'This browser',
      'Joined',
      'Another browser',
      'Server',
    ])
  })
})
