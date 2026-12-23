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
import { mount, type VueWrapper, flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { job, jobsStore } from './support/jobsViewMocks'

vi.mock('@/stores/jobs', async () => {
  const { jobsStore } = await import('./support/jobsViewMocks')
  return { useJobsStore: () => jobsStore }
})
vi.mock('@/utils/jobDisplay', async () =>
  (await import('./support/jobsViewMocks')).jobDisplayModule(),
)

import JobsView from '@/views/system/JobsView.vue'
import { JOBS_MENU_READ_STORAGE_KEY } from '@/utils/jobDisplay'

describe('JobsView', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    jobsStore.jobs = []
    jobsStore.notificationJobs = []
    jobsStore.dismiss.mockReset()
    jobsStore.cancel.mockReset()
    jobsStore.clearStaleJobs.mockReset()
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
        { path: '/audiobooks/:id', name: 'audiobook-detail', component: { template: '<div />' } },
      ],
    })
    await router.push('/jobs')
    await router.isReady()
    // Modals rendered in place, to be found in the page
    wrapper = mount(JobsView, { global: { plugins: [router], stubs: { teleport: true } } })
    return { wrapper, router }
  }

  const rows = (w: VueWrapper) => w.findAll('[data-testid="job-row"]')

  describe('sections', () => {
    const sectionHeadings = (w: VueWrapper) =>
      w.findAll('[data-testid="jobs-section"]').map((heading) => heading.text())

    it('separates the jobs in progress, finished and stale, in that order, with their counts', async () => {
      jobsStore.jobs = [
        job({ id: 'old', status: 'done', active: false, cancelable: false, stale: true }),
        job({ id: 'done', status: 'done', active: false, cancelable: false }),
        job({ id: 'run' }),
        job({ id: 'failed', status: 'failed', active: false, cancelable: false }),
      ]
      const { wrapper: w } = await mountView()

      expect(sectionHeadings(w)).toEqual(['In progress (1)', 'Finished (2)', 'Stale (1)'])
      expect(rows(w).map((row) => row.attributes('data-job-id'))).toEqual([
        'run',
        'done',
        'failed',
        'old',
      ])
    })

    it('hides an empty section, and a section the filter leaves empty', async () => {
      jobsStore.jobs = [
        job({ id: 'run' }),
        job({ id: 'done', title: 'Moving Dune', status: 'done', active: false, cancelable: false }),
      ]
      const { wrapper: w } = await mountView()
      expect(sectionHeadings(w)).toEqual(['In progress (1)', 'Finished (1)'])

      await w.find('.filter-input').setValue('dune')

      expect(sectionHeadings(w)).toEqual(['Finished (1)'])
    })
  })

  it('lists every job with its details, start and state bar', async () => {
    jobsStore.jobs = [
      job(),
      job({
        id: 'scan-1',
        title: 'Scan failed: Dune',
        message: 'Root unavailable',
        status: 'failed',
        active: false,
        cancelable: false,
      }),
    ]
    const { wrapper: w } = await mountView()

    expect(w.find('h1').text()).toContain('Jobs')
    expect(rows(w)).toHaveLength(2)
    expect(rows(w)[0]!.text()).toContain('Scanning Audiobooks A for unmatched files')
    expect(rows(w)[0]!.text()).toContain('Library Import · started at 10:40')
    expect(rows(w)[0]!.get('[data-testid="job-bar"]').attributes('data-state')).toBe('running')
    expect(rows(w)[0]!.find('.col-started').text()).not.toBe('')
    expect(rows(w)[1]!.get('[data-testid="job-bar"]').attributes('data-state')).toBe('failed')
  })

  it('shows a job waiting for the user under In progress, its details saying so, with its link', async () => {
    jobsStore.jobs = [
      job({
        id: 'wait',
        status: 'waiting',
        message: 'Library Import · Waiting for you: the other scan',
      }),
    ]
    const { wrapper: w } = await mountView()

    expect(w.find('[data-testid="jobs-section"]').text()).toContain('In progress')
    expect(rows(w)[0]!.find('.col-details').text()).toContain('Waiting for you')
    expect(rows(w)[0]!.get('[data-testid="job-bar"]').attributes('data-state')).toBe('waiting')
    expect(rows(w)[0]!.find('a.title-link').attributes('href')).toBe('/library-import?rootFolder=7')
  })

  it("leads to the job's source from its title", async () => {
    jobsStore.jobs = [job()]
    const { wrapper: w, router } = await mountView()

    await rows(w)[0]!.find('a.title-link').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/library-import?rootFolder=7')
  })

  it('cancels a cancelable job, and dismisses one that ended', async () => {
    jobsStore.jobs = [
      job(),
      job({
        id: 'scan-1',
        status: 'done',
        active: false,
        cancelable: false,
        title: 'Scan done',
        stale: true,
      }),
    ]
    const { wrapper: w } = await mountView()

    expect(rows(w)[0]!.find('[data-testid="job-dismiss"]').exists()).toBe(false)
    expect(rows(w)[1]!.find('[data-testid="job-cancel"]').exists()).toBe(false)
    await rows(w)[0]!.find('[data-testid="job-cancel"]').trigger('click')
    await rows(w)[1]!.find('[data-testid="job-dismiss"]').trigger('click')

    expect(jobsStore.cancel).toHaveBeenCalledWith('library-import-scan')
    expect(jobsStore.dismiss).toHaveBeenCalledWith('scan-1')
  })

  // Started from another browser: canceling it stops it there too, so the page asks first
  it('asks first before canceling a scan started from another browser', async () => {
    jobsStore.jobs = [job({ startedElsewhere: true })]
    const { wrapper: w } = await mountView()
    const joinedModal = () => w.find('[data-testid="cancel-joined-modal"]')

    await rows(w)[0]!.find('[data-testid="job-cancel"]').trigger('click')
    expect(joinedModal().exists()).toBe(true)
    expect(jobsStore.cancel).not.toHaveBeenCalled()

    await joinedModal().get('.btn-danger').trigger('click')
    expect(jobsStore.cancel).toHaveBeenCalledWith('library-import-scan')
  })

  // Hiding the button moves the row's other buttons: it stays, disabled, and says why
  it('shows a Cancel that is blocked disabled, with its reason, and sends nothing', async () => {
    jobsStore.jobs = [job({ cancelBlockedReason: 'The cancel is on its way to the server' })]
    const { wrapper: w } = await mountView()
    const cancelButton = rows(w)[0]!.get('[data-testid="job-cancel"]')

    expect(cancelButton.attributes('disabled')).toBeDefined()
    expect(
      cancelButton.element.parentElement?.querySelector('.disabled-reason-tip')?.textContent,
    ).toBe('The cancel is on its way to the server')
    await cancelButton.trigger('click')
    expect(jobsStore.cancel).not.toHaveBeenCalled()
  })

  it('says why a button is blocked to the keyboard and screen readers, not only as a tooltip', async () => {
    const reason = 'The cancel is on its way to the server'
    jobsStore.jobs = [job({ cancelBlockedReason: reason })]
    const { wrapper: w } = await mountView()
    const wrap = rows(w)[0]!.get('.job-dismiss-wrap')
    const cancelButton = wrap.get('[data-testid="job-cancel"]')

    // A tab stop named by the action and the reason, said once
    expect(wrap.attributes('tabindex')).toBe('0')
    expect(wrap.attributes('aria-label')).toBe(`Cancel ${job().title}, unavailable: ${reason}`)
    expect(cancelButton.attributes('aria-describedby')).toBeUndefined()
    expect(cancelButton.attributes('aria-label')).toBe(`Cancel ${job().title}`)

    // Nothing blocks it: a plain button, no extra tab stop
    jobsStore.jobs = [job()]
    await w.vm.$nextTick()
    const free = rows(w)[0]!.get('.job-dismiss-wrap')
    expect(free.attributes('tabindex')).toBeUndefined()
    expect(free.attributes('aria-label')).toBeUndefined()
  })

  it('says why a stale job cannot be dismissed or its results opened, the same way', async () => {
    const reason = 'Stale result: this scan was replaced by a more recent scan of the same folder'
    jobsStore.jobs = [
      job({
        status: 'done',
        active: false,
        cancelable: false,
        stale: true,
        clearBlockedReason: 'Dismiss waits for the scan to finish being replaced',
        action: { kind: 'results', label: 'See job results', disabledReason: reason },
      }),
    ]
    const { wrapper: w } = await mountView()

    const action = rows(w)[0]!.get('.job-action-wrap')
    expect(action.attributes('tabindex')).toBe('0')
    expect(action.attributes('aria-label')).toBe(
      `See job results ${job().title}, unavailable: ${reason}`,
    )
    expect(action.get('button').attributes('aria-describedby')).toBeUndefined()
    const dismiss = rows(w)[0]!.get('.job-dismiss-wrap')
    expect(dismiss.attributes('aria-label')).toBe(
      `Dismiss ${job().title}, unavailable: Dismiss waits for the scan to finish being replaced`,
    )
  })

  it('leaves the state bar out of what a screen reader reads: the state is in the row already', async () => {
    jobsStore.jobs = [job()]
    const { wrapper: w } = await mountView()

    const bar = rows(w)[0]!.get('.jobs-row-bar').element
    expect(bar.closest('[role="cell"]')?.getAttribute('aria-hidden')).toBe('true')
  })

  it('closes the question once the scan can no longer be canceled', async () => {
    jobsStore.jobs = [job({ startedElsewhere: true })]
    const { wrapper: w } = await mountView()
    await rows(w)[0]!.find('[data-testid="job-cancel"]').trigger('click')
    expect(w.find('[data-testid="cancel-joined-modal"]').exists()).toBe(true)

    jobsStore.jobs = [
      job({ startedElsewhere: true, status: 'done', active: false, cancelable: false }),
    ]
    await w.vm.$nextTick()

    expect(w.find('[data-testid="cancel-joined-modal"]').exists()).toBe(false)
    expect(jobsStore.cancel).not.toHaveBeenCalled()
  })

  // A screen reader listing the buttons hears which job each one acts on
  it('names the job in its Cancel and Dismiss buttons', async () => {
    jobsStore.jobs = [
      job({ title: 'Scan running' }),
      job({
        id: 'scan-1',
        status: 'done',
        active: false,
        cancelable: false,
        title: 'Scan done',
        stale: true,
      }),
    ]
    const { wrapper: w } = await mountView()

    expect(rows(w)[0]!.find('[data-testid="job-cancel"]').attributes('aria-label')).toBe(
      'Cancel Scan running',
    )
    expect(rows(w)[1]!.find('[data-testid="job-dismiss"]').attributes('aria-label')).toBe(
      'Dismiss Scan done',
    )
  })

  // Only stale jobs are cleared, all of them: the filter only changes what is shown
  it('clears every stale job, those the filter hides too, saying so', async () => {
    jobsStore.jobs = [
      job(),
      job({ id: 'done', status: 'done', active: false, cancelable: false }),
      job({
        id: 'old',
        title: 'Old scan',
        status: 'done',
        active: false,
        cancelable: false,
        stale: true,
      }),
      job({
        id: 'hidden',
        title: 'Hidden scan',
        status: 'done',
        active: false,
        cancelable: false,
        stale: true,
      }),
    ]
    const { wrapper: w } = await mountView()
    await w.find('input.filter-input').setValue('old')

    const clearStale = w.get('[data-testid="jobs-clear-stale"]')
    expect(clearStale.text()).toBe('Clear stale')
    // Its name holds its visible text (voice control); the tooltip says the filter is ignored
    expect(clearStale.attributes('aria-label')).toBe('Clear stale jobs')
    expect(clearStale.attributes('title')).toBe('Clear all stale jobs, those the filter hides too')
    expect(w.find('[data-testid="jobs-clear"]').exists()).toBe(false)
    await clearStale.trigger('click')

    expect(jobsStore.clearStaleJobs).toHaveBeenCalledTimes(1)
  })

  it('has nothing to clear without a stale job', async () => {
    jobsStore.jobs = [job(), job({ id: 'done', status: 'done', active: false, cancelable: false })]
    const { wrapper: w } = await mountView()

    expect(w.get('[data-testid="jobs-clear-stale"]').attributes('disabled')).toBeDefined()
  })

  // A folder's latest scan is what the folder shows: no Dismiss until it is stale
  it('offers Dismiss on stale jobs only', async () => {
    jobsStore.jobs = [
      job({ id: 'done', status: 'done', active: false, cancelable: false }),
      job({ id: 'old', status: 'done', active: false, cancelable: false, stale: true }),
    ]
    const { wrapper: w } = await mountView()

    const dismissOf = (jobId: string) =>
      rows(w)
        .find((row) => row.attributes('data-job-id') === jobId)!
        .find('[data-testid="job-dismiss"]')
    expect(dismissOf('done').exists()).toBe(false)
    expect(dismissOf('old').exists()).toBe(true)
  })

  // A stale scan whose cancel the server has not confirmed: its Dismiss is disabled, saying why
  it('disables Dismiss on a stale job that cannot be cleared yet, saying why', async () => {
    const reason = 'Its cancel is not confirmed yet: it can be cleared once the server confirms it'
    jobsStore.jobs = [
      job({
        id: 'unsent',
        status: 'canceled',
        active: false,
        cancelable: false,
        stale: true,
        clearBlockedReason: reason,
      }),
    ]
    const { wrapper: w } = await mountView()

    const dismiss = rows(w)[0]!.get('[data-testid="job-dismiss"]')
    expect(dismiss.attributes('disabled')).toBeDefined()
    // On a wrapper: a disabled button shows no tooltip in every browser
    expect(dismiss.element.parentElement?.querySelector('.disabled-reason-tip')?.textContent).toBe(
      reason,
    )
    await dismiss.trigger('click')
    expect(jobsStore.dismiss).not.toHaveBeenCalled()
  })

  // Seen on this page, the jobs are read: the cog stops counting them
  it('marks the jobs of the cog read, those arriving while it is open too', async () => {
    jobsStore.notificationJobs = [job()]
    const { wrapper: w } = await mountView()
    const read = () => JSON.parse(sessionStorage.getItem(JOBS_MENU_READ_STORAGE_KEY) ?? '[]')

    expect(read()).toHaveLength(1)

    jobsStore.notificationJobs = [job(), job({ id: 'scan-2', title: 'Scan of Audiobooks B' })]
    await w.vm.$nextTick()

    expect(read()).toHaveLength(2)
  })

  it('filters the jobs on their title and details', async () => {
    jobsStore.jobs = [
      job(),
      job({ id: 'scan-2', title: 'Scan of Audiobooks B', message: 'Copying to /new' }),
    ]
    const { wrapper: w } = await mountView()

    await w.find('input.filter-input').setValue('copying')

    expect(rows(w)).toHaveLength(1)
    expect(rows(w)[0]!.text()).toContain('Scan of Audiobooks B')
  })

  it('says when there are no jobs', async () => {
    const { wrapper: w } = await mountView()

    expect(rows(w)).toHaveLength(0)
    expect(w.text()).toContain('No jobs')
    // What the page lists for now: Library Import scans
    expect(w.text()).toContain('Library Import scans of this session')
    expect(w.text()).not.toContain('moves')
    expect(w.text()).not.toContain('deletes')
  })
})
