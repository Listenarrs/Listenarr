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
import { jobRowSlot } from '@/utils/jobRowSlot'
import { resultsReveal } from '@/utils/resultsReveal'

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

const SLOT_MS = 200

function showTab(visible: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible })
}

// Whether the user asked the system for less motion
function preferReducedMotion(reduced: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia
}

describe('JobsView slots: a row opens its room, then is revealed; it closes its room when it leaves', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    resultsReveal.holdMs = 300
    resultsReveal.fadeMs = 200
    jobRowSlot.ms = SLOT_MS
    showTab(true)
    preferReducedMotion(false)
    jobsStore.jobs = []
    jobsStore.synced = true
    sessionStorage.clear()
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.useRealTimers()
    resultsReveal.holdMs = 0
    resultsReveal.fadeMs = 0
    jobRowSlot.ms = 0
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

  const rows = (w: VueWrapper) => w.findAll('[data-testid="job-row"]')
  const leaving = (w: VueWrapper) => w.findAll('[data-testid="job-row-leaving"]')
  const line = (w: VueWrapper) => w.find('[data-testid="job-change-line"]')
  const sectionTitles = (w: VueWrapper) =>
    w.findAll('[data-testid="jobs-section"]').map((section) => section.text())
  const tick = async (w: VueWrapper, ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await w.vm.$nextTick()
  }

  it('opens an empty slot for a job that appears in front of the user, then reveals it', async () => {
    const w = await mountView()

    jobsStore.jobs = [job()]
    await w.vm.$nextTick()

    expect(rows(w)[0]!.classes()).toContain('jobs-row--entering')
    expect(line(w).exists()).toBe(false)
    // The section it opens in opens too
    expect(w.get('[data-testid="jobs-section"]').classes()).toContain('data-grid-section--opening')

    await tick(w, SLOT_MS - 1)
    expect(rows(w)[0]!.classes()).toContain('jobs-row--entering')
    expect(line(w).exists()).toBe(false)

    await tick(w, 1)
    expect(rows(w)[0]!.classes()).not.toContain('jobs-row--entering')
    expect(line(w).text()).toBe('Scan of Audiobooks A')

    await tick(w, resultsReveal.holdMs + resultsReveal.fadeMs)
    expect(line(w).exists()).toBe(false)
  })

  // The page can open before the server's list arrives (a reload on the Jobs page): the jobs that list
  // brings are the state the page opens in, not jobs that appear
  it('opens no slot and shows no line for the jobs the first fetch brings', async () => {
    jobsStore.synced = false
    const w = await mountView()

    jobsStore.jobs = [job({ status: 'done', title: 'Scan of Audiobooks A finished', ...ended })]
    await w.vm.$nextTick()
    jobsStore.synced = true
    await w.vm.$nextTick()

    expect(rows(w)).toHaveLength(1)
    expect(rows(w)[0]!.classes()).not.toContain('jobs-row--entering')
    // Not even once its room would have opened
    await tick(w, SLOT_MS + 1)
    expect(line(w).exists()).toBe(false)

    // Once synced, a job that appears is revealed as before
    jobsStore.jobs = [...jobsStore.jobs, job({ id: 'library-import-scan-2' })]
    await w.vm.$nextTick()
    expect(w.get('[data-job-id="library-import-scan-2"]').classes()).toContain('jobs-row--entering')
  })

  it('opens no slot and shows no line for the jobs the page opens on', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()

    expect(rows(w)[0]!.classes()).not.toContain('jobs-row--entering')
    expect(line(w).exists()).toBe(false)
  })

  it('moves a job to its new section through a closing slot and an opening one, then reveals it', async () => {
    jobsStore.jobs = [job(), job({ id: 'other', startedAt: '2026-08-08T10:39:00Z' })]
    const w = await mountView()

    jobsStore.jobs = [
      { ...jobsStore.jobs[0]!, status: 'done', title: 'Scan of A finished', ...ended },
      jobsStore.jobs[1]!,
    ]
    await w.vm.$nextTick()

    // The old place stays, emptied, and closes; the new one opens; counts are the real ones
    expect(leaving(w)).toHaveLength(1)
    expect(leaving(w)[0]!.classes()).toContain('jobs-row--leaving')
    expect(leaving(w)[0]!.attributes('inert')).toBeDefined()
    expect(sectionTitles(w)).toEqual(['In progress (1)', 'Finished (1)'])
    const moved = rows(w).find((row) => row.attributes('data-job-id') === 'library-import-scan-1')!
    expect(moved.classes()).toContain('jobs-row--entering')
    expect(line(w).exists()).toBe(false)

    await tick(w, SLOT_MS)

    expect(leaving(w)).toHaveLength(0)
    expect(rows(w)).toHaveLength(2)
    expect(line(w).text()).toBe('Scan of A finished: Library Import')
  })

  it('closes the section a job leaves last, its count at zero', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()

    jobsStore.jobs = [{ ...jobsStore.jobs[0]!, status: 'done', ...ended }]
    await w.vm.$nextTick()

    const [inProgress] = w.findAll('[data-testid="jobs-section"]')
    expect(inProgress!.text()).toBe('In progress (0)')
    expect(inProgress!.classes()).toContain('data-grid-section--closing')

    await tick(w, SLOT_MS)
    expect(sectionTitles(w)).toEqual(['Finished (1)'])
  })

  it('closes the slot of a job that leaves the page', async () => {
    jobsStore.jobs = [{ ...job(), status: 'done', stale: true, ...ended }]
    const w = await mountView()

    jobsStore.jobs = []
    await w.vm.$nextTick()
    expect(leaving(w)).toHaveLength(1)

    await tick(w, SLOT_MS)
    expect(leaving(w)).toHaveLength(0)
  })

  it('never takes a row away and brings it back: a moved job is in every render', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()
    const seen: number[] = []
    const record = () =>
      seen.push(w.findAll('[data-job-id], [data-testid="job-row-leaving"]').length)
    record()

    jobsStore.jobs = [{ ...jobsStore.jobs[0]!, status: 'done', ...ended }]
    await w.vm.$nextTick()
    record()
    await tick(w, SLOT_MS / 2)
    record()
    await tick(w, SLOT_MS / 2)
    record()

    // Two lines while it moves (the closing place and the opening one), one before and after
    expect(seen).toEqual([1, 2, 2, 1])
  })

  it('opens and closes nothing in a hidden tab', async () => {
    jobsStore.jobs = [job()]
    const w = await mountView()
    showTab(false)

    jobsStore.jobs = [{ ...jobsStore.jobs[0]!, status: 'done', ...ended }, job({ id: 'new' })]
    await w.vm.$nextTick()

    expect(leaving(w)).toHaveLength(0)
    expect(w.findAll('.jobs-row--entering')).toHaveLength(0)
  })

  it('opens and closes at once when the user prefers less motion, the reveal still playing', async () => {
    preferReducedMotion(true)
    jobsStore.jobs = [job()]
    const w = await mountView()

    jobsStore.jobs = [
      { ...jobsStore.jobs[0]!, status: 'done', title: 'Scan of A finished', ...ended },
    ]
    await w.vm.$nextTick()

    expect(leaving(w)).toHaveLength(0)
    expect(w.findAll('.jobs-row--entering')).toHaveLength(0)
    expect(line(w).text()).toBe('Scan of A finished: Library Import')
  })
})
