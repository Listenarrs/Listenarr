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
  synced: true,
  notificationJobs: [] as JobEntry[],
  get staleJobIds() {
    return this.jobs.filter((jobEntry) => jobEntry.stale).map((jobEntry) => jobEntry.id)
  },
  dismiss: vi.fn(),
  cancel: vi.fn(async () => undefined),
  clearStaleJobs: vi.fn(),
})

vi.mock('@/stores/jobs', () => ({ useJobsStore: () => jobsStore }))

import JobsView from '@/views/system/JobsView.vue'
import { resultsReveal } from '@/utils/resultsReveal'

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

// Where the tab is, for a test: the document's own flag is what the page reads
function showTab(visible: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible })
}

describe('JobsView reveal of a job changing state', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    resultsReveal.holdMs = 300
    resultsReveal.fadeMs = 200
    showTab(true)
    jobsStore.jobs = []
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

  const row = (w: VueWrapper) => w.get('[data-testid="job-row"]')
  const line = (w: VueWrapper) => w.find('[data-testid="job-change-line"]')

  async function change(w: VueWrapper, overrides: Partial<JobEntry>) {
    jobsStore.jobs = [{ ...jobsStore.jobs[0]!, ...overrides }]
    await w.vm.$nextTick()
  }

  const FINISHED = {
    title: 'Scan of Audiobooks A finished',
    message: '3 unmatched books · Library Import',
    status: 'done' as const,
    ...ended,
  }

  it('greys a row under a line saying what happened, readable for the hold, then fades', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()
    expect(line(w).exists()).toBe(false)

    await change(w, FINISHED)

    expect(line(w).text()).toBe('Scan of Audiobooks A finished: 3 unmatched books')
    expect(row(w).classes()).toContain('jobs-row--revealing')
    await vi.advanceTimersByTimeAsync(resultsReveal.holdMs - 1)
    expect(line(w).exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(1 + resultsReveal.fadeMs)
    expect(line(w).exists()).toBe(false)
    expect(row(w).classes()).not.toContain('jobs-row--revealing')
  })

  // A live region that appears with its text is often not announced: the region is there from the
  // start, and its text changes. The line that fades is for the eyes
  it('says what happened from a region that was there all along, the visible line being only a picture', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()
    // One region for the page, not one in each row
    const region = () => w.get('[data-testid="job-change-announcer"]')
    const regionElement = region().element
    expect(region().attributes('role')).toBe('status')
    expect(region().text()).toBe('')

    await change(w, FINISHED)

    expect(region().element).toBe(regionElement)
    expect(region().text()).toBe('Scan of Audiobooks A finished: 3 unmatched books')
    expect(line(w).attributes('aria-hidden')).toBe('true')
    expect(line(w).attributes('role')).toBeUndefined()
    await vi.advanceTimersByTimeAsync(resultsReveal.holdMs + resultsReveal.fadeMs)
    expect(region().element).toBe(regionElement)
    expect(region().text()).toBe('')
  })

  it('has one region for the whole page, saying the changes of every row', async () => {
    jobsStore.jobs = [job(), job({ id: 'other', title: 'Another scan' })]
    const w = await mountView()

    jobsStore.jobs = [
      { ...jobsStore.jobs[0]!, ...FINISHED },
      { ...jobsStore.jobs[1]!, title: 'Another scan canceled', status: 'canceled', ...ended },
    ]
    await w.vm.$nextTick()

    expect(w.findAll('[data-testid="job-change-announcer"]')).toHaveLength(1)
    expect(w.get('[data-testid="job-change-announcer"]').text()).toBe(
      'Scan of Audiobooks A finished: 3 unmatched books. Another scan canceled',
    )
  })

  it('joins the lines with one full stop: a line that ends with its own is not followed by another', async () => {
    jobsStore.jobs = [job(), job({ id: 'other', title: 'Another scan' })]
    const w = await mountView()

    jobsStore.jobs = [
      {
        ...jobsStore.jobs[0]!,
        title: 'Scan failed',
        message: 'Root unavailable.',
        status: 'failed',
        ...ended,
      },
      { ...jobsStore.jobs[1]!, title: 'Another scan canceled', status: 'canceled', ...ended },
    ]
    await w.vm.$nextTick()

    expect(w.get('[data-testid="job-change-announcer"]').text()).toBe(
      'Scan failed: Root unavailable. Another scan canceled',
    )
  })

  it.each([
    [
      'a failure, with its reason',
      {
        title: 'Scan of Audiobooks A failed',
        message: 'Root unavailable',
        status: 'failed',
        ...ended,
      },
      'Scan of Audiobooks A failed: Root unavailable',
    ],
    [
      'a cancel',
      {
        title: 'Scan of Audiobooks A canceled',
        message: 'Library Import',
        status: 'canceled',
        ...ended,
      },
      'Scan of Audiobooks A canceled',
    ],
    [
      'a scan replaced by a newer one',
      { status: 'done', stale: true, ...ended },
      'Replaced by a newer scan',
    ],
    [
      'results the server lost',
      { status: 'done', stale: true, resultsLost: true, ...ended },
      'The server no longer has its results',
    ],
  ] as Array<[string, Partial<JobEntry>, string]>)('says %s', async (_name, overrides, text) => {
    jobsStore.jobs = [job()]
    const w = await mountView()

    await change(w, overrides)

    expect(line(w).text()).toBe(text)
  })

  it('keeps the line on the row when it moves to its new section', async () => {
    jobsStore.jobs = [job(), job({ id: 'other', title: 'Another scan' })]
    const w = await mountView()

    jobsStore.jobs = [{ ...jobsStore.jobs[0]!, ...FINISHED }, jobsStore.jobs[1]!]
    await w.vm.$nextTick()

    const sections = w.findAll('[data-testid="jobs-section"]').map((heading) => heading.text())
    expect(sections).toEqual(['In progress (1)', 'Finished (1)'])
    const finished = w
      .findAll('[data-testid="job-row"]')
      .find((candidate) => candidate.attributes('data-job-id') === 'library-import-scan-1')!
    expect(finished.find('[data-testid="job-change-line"]').exists()).toBe(true)
  })

  it('shows none when the page opens on jobs already in their state', async () => {
    jobsStore.jobs = [{ ...job(), ...FINISHED }]
    const w = await mountView()
    expect(line(w).exists()).toBe(false)

    // Another change of the list that is no change of state (a job that appears is revealed: JobsViewSlots)
    jobsStore.jobs = [{ ...jobsStore.jobs[0]!, message: 'Library Import · still the same' }]
    await w.vm.$nextTick()

    expect(line(w).exists()).toBe(false)
  })

  it('shows none in a hidden tab, and does not play it when the tab is shown again', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()
    showTab(false)

    await change(w, FINISHED)
    showTab(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await w.vm.$nextTick()
    // Another change of the list, now that the tab is shown: what happened unseen stays unplayed
    jobsStore.jobs = [{ ...jobsStore.jobs[0]!, message: 'Library Import · still the same' }]
    await w.vm.$nextTick()

    expect(line(w).exists()).toBe(false)
  })
})
