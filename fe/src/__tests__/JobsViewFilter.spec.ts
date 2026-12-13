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

import { formatJobTime } from '@/utils/jobDisplay'

describe('JobsView filter', () => {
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

  async function filteredIds(w: VueWrapper, text: string) {
    await w.get('input.filter-input').setValue(text)
    return w.findAll('[data-testid="job-row"]').map((row) => row.attributes('data-job-id'))
  }

  const failed = job({ id: 'failed', status: 'failed', ...ended })
  const done = job({
    id: 'done',
    status: 'done',
    startedAt: '2026-08-08T10:40:00Z',
    finishedAt: '2026-08-08T10:41:15Z',
    ...ended,
  })
  const canceled = job({ id: 'canceled', status: 'canceled', ...ended })
  const queued = job({ id: 'queued', status: 'queued', startedAt: undefined })
  const running = job({ id: 'running' })
  const joined = job({ id: 'joined', origin: 'joined' })
  const seen = job({ id: 'seen', origin: 'elsewhere' })
  const move = job({
    id: 'move',
    kind: 'move',
    origin: undefined,
    cancelable: false,
    progress: 3,
    startedAt: undefined,
  })
  const stale = job({
    id: 'stale',
    status: 'done',
    stale: true,
    ...ended,
    action: {
      kind: 'results',
      label: 'View results',
      disabledReason: 'Stale result: this scan was replaced by a more recent scan',
    },
  })
  const all = [failed, done, canceled, queued, running, joined, seen, move, stale]

  it.each([
    ['failed', ['failed']],
    ['canceled', ['canceled']],
    ['another browser', ['seen']],
    ['joined', ['joined']],
    ['server', ['move']],
    ['waiting', ['queued']],
    ['stale', ['stale']],
    ['in progress', ['queued', 'running', 'joined', 'seen', 'move']],
    ['finished', ['failed', 'done', 'canceled']],
    ['replaced', ['stale']],
    ['1m 15s', ['done']],
  ])('keeps the jobs whose %s matches', async (text, ids) => {
    jobsStore.jobs = all
    const w = await mountView()

    expect((await filteredIds(w, text)).sort()).toEqual([...ids].sort())
  })

  it('finds a job by its time, as the page shows it', async () => {
    jobsStore.jobs = all
    const w = await mountView()

    expect(await filteredIds(w, formatJobTime('2026-08-08T10:41:15Z'))).toEqual(['done'])
  })

  it('ignores the case and the spaces around the text', async () => {
    jobsStore.jobs = all
    const w = await mountView()

    expect(await filteredIds(w, '  ANOTHER Browser ')).toEqual(['seen'])
  })

  it('clears every stale job whatever the filter shows', async () => {
    jobsStore.jobs = all
    const w = await mountView()
    await filteredIds(w, 'failed')

    await w.get('[data-testid="jobs-clear-stale"]').trigger('click')

    expect(jobsStore.clearStaleJobs).toHaveBeenCalledOnce()
  })
})
