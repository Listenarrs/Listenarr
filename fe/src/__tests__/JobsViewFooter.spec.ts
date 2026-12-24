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
import { SCAN_JOB_STALE_HISTORY_KEPT } from '@/utils/libraryImportScanTask'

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

describe('JobsView footer and the Stale title', () => {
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

  const footer = (w: VueWrapper) => w.get('[data-testid="jobs-footer"]')
  const staleJobs = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      job({ id: `old-${index}`, status: 'done', stale: true, ...ended }),
    )

  it('counts the jobs in a footer that is part of the table frame, with the legend', async () => {
    jobsStore.jobs = [job({ id: 'a' }), job({ id: 'b' }), job({ id: 'c' })]
    const w = await mountView()

    expect(footer(w).get('[data-testid="jobs-count"]').text()).toBe('3 jobs')
    // The frame holds the scrolling table and the footer, and the legend is in the footer
    const frame = footer(w).element.closest('[data-testid="jobs-frame"]')
    expect(frame).not.toBeNull()
    expect(frame!.querySelector('[data-testid="jobs-table"]')).not.toBeNull()
    expect(footer(w).find('[data-testid="jobs-legend"]').exists()).toBe(true)
    expect(footer(w).element.closest('[data-testid="jobs-table"]')).toBeNull()
  })

  it('says how many of the jobs a filter leaves, and counts one job in the singular', async () => {
    jobsStore.jobs = [job({ id: 'a' }), job({ id: 'b', status: 'failed', ...ended })]
    const w = await mountView()
    await w.get('input.filter-input').setValue('failed')

    expect(footer(w).get('[data-testid="jobs-count"]').text()).toBe('1 of 2 jobs')

    jobsStore.jobs = [job({ id: 'a' })]
    await w.get('input.filter-input').setValue('')
    expect(footer(w).get('[data-testid="jobs-count"]').text()).toBe('1 job')
  })

  it('keeps the footer, its count and the legend when there is no job', async () => {
    const w = await mountView()

    expect(footer(w).get('[data-testid="jobs-count"]').text()).toBe('0 jobs')
    expect(footer(w).find('[data-testid="jobs-legend"]').exists()).toBe(true)
  })

  it('titles the Stale section as plain below the maximum kept', async () => {
    jobsStore.jobs = staleJobs(SCAN_JOB_STALE_HISTORY_KEPT - 1)
    const w = await mountView()

    expect(w.get('[data-testid="jobs-section"]').text()).toBe(
      `Stale (${SCAN_JOB_STALE_HISTORY_KEPT - 1})`,
    )
  })

  it('says the maximum history is reached when the Stale section holds the maximum kept', async () => {
    jobsStore.jobs = staleJobs(SCAN_JOB_STALE_HISTORY_KEPT)
    const w = await mountView()

    const title = w.get('[data-testid="jobs-section"]')
    expect(title.text()).toBe(
      `Stale (${SCAN_JOB_STALE_HISTORY_KEPT}) · maximum history reached, the oldest are erased`,
    )
    // The whole sentence, when the title is cut short
    expect(title.attributes('title')).toBe(title.text())
  })
})
