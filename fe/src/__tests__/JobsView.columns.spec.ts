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
import { reasonShown } from './support/reasonShown'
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
import { jobDuration } from '@/utils/jobDisplay'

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

  describe('Action column', () => {
    const actionButton = (row: ReturnType<typeof rows>[number]) =>
      row.find('.col-action [data-testid="job-action"]')

    it("comes first, with the job's button", async () => {
      jobsStore.jobs = [job()]
      const { wrapper: w } = await mountView()

      expect(w.find('.jobs-header > div').text()).toBe('Action')
      expect(rows(w)[0]!.element.firstElementChild?.classList).toContain('col-action')
      // Icon only: the full text is the button's name, and its tooltip
      expect(actionButton(rows(w)[0]!).text()).toBe('')
      expect(actionButton(rows(w)[0]!).attributes('aria-label')).toBe(
        `Follow job progress ${job().title}`,
      )
      expect(rows(w)[0]!.get('.job-action-wrap').attributes('title')).toBe('Follow job progress')
    })

    it('follows a running job, and shows the results of a finished one', async () => {
      jobsStore.jobs = [
        job(),
        job({
          id: 'scan-b',
          status: 'done',
          active: false,
          cancelable: false,
          to: { name: 'library-import', query: { rootFolder: '9' } },
          action: {
            kind: 'results',
            label: 'See job results',
            to: { name: 'library-import', query: { rootFolder: '9' } },
          },
        }),
      ]
      const { wrapper: w, router } = await mountView()

      expect(actionButton(rows(w)[1]!).attributes('aria-label')).toBe(
        `See job results ${job().title}`,
      )
      await actionButton(rows(w)[1]!).trigger('click')
      await flushPromises()

      expect(router.currentRoute.value.fullPath).toBe('/library-import?rootFolder=9')
    })

    it('grays out a stale job, says why, and does not link its title', async () => {
      const reason = 'Stale result: this scan was replaced by a more recent scan of the same folder'
      jobsStore.jobs = [
        job({
          status: 'done',
          active: false,
          cancelable: false,
          stale: true,
          to: undefined,
          action: { kind: 'results', label: 'See job results', disabledReason: reason },
        }),
      ]
      const { wrapper: w, router } = await mountView()
      const row = rows(w)[0]!

      expect(actionButton(row).attributes('disabled')).toBeDefined()
      expect(reasonShown(row.get('.col-action .disabled-reason'))).toBe(reason)
      // Greyed, still the icon with its name; the reason is the tooltip
      expect(actionButton(row).attributes('aria-label')).toBe(`See job results ${job().title}`)
      expect(actionButton(row).find('svg').exists()).toBe(true)
      expect(row.find('a.title-link').exists()).toBe(false)
      expect(row.classes()).toContain('jobs-row--stale')
      await actionButton(row).trigger('click')
      expect(router.currentRoute.value.name).toBe('jobs')
    })

    it('has no button for a job without results to show', async () => {
      jobsStore.jobs = [job({ id: 'scan-2', action: undefined, cancelable: false })]
      const { wrapper: w } = await mountView()

      expect(rows(w)[0]!.find('.col-action').exists()).toBe(true)
      expect(actionButton(rows(w)[0]!).exists()).toBe(false)
    })
  })

  describe('Finished and Duration columns', () => {
    afterEach(() => vi.useRealTimers())

    it('shows when a job finished and how long it took', async () => {
      jobsStore.jobs = [
        job({
          status: 'done',
          active: false,
          cancelable: false,
          startedAt: '2026-08-08T10:40:00Z',
          finishedAt: '2026-08-08T10:42:05Z',
        }),
      ]
      const { wrapper: w } = await mountView()

      expect(w.findAll('.jobs-header > div').map((cell) => cell.text())).toEqual([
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
      expect(rows(w)[0]!.find('.col-finished').text()).not.toBe('-')
      expect(rows(w)[0]!.find('.col-duration').text()).toBe('2m 05s')
    })

    it('shows no duration when the start is unknown', async () => {
      jobsStore.jobs = [job({ id: 'scan-2', startedAt: undefined, action: undefined })]
      const { wrapper: w } = await mountView()

      expect(rows(w)[0]!.find('.col-duration').text()).toBe('-')
    })

    // The clock ticks every second while a job runs: only the rows that read it are drawn again
    it('redraws only the rows of running jobs when the clock ticks', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(new Date('2026-08-08T10:40:45Z'))
      jobsStore.jobs = [
        job({ id: 'running' }),
        job({
          id: 'ended',
          status: 'done',
          active: false,
          cancelable: false,
          finishedAt: '2026-08-08T10:41:00Z',
        }),
      ]
      const { wrapper: w } = await mountView()
      vi.mocked(jobDuration).mockClear()

      vi.advanceTimersByTime(3000)
      await w.vm.$nextTick()

      const drawnJobs = new Set(vi.mocked(jobDuration).mock.calls.map(([drawn]) => drawn.id))
      expect([...drawnJobs]).toEqual(['running'])
    })

    // The jobs store builds every job's links again whenever any job changes: same place, new objects
    it('leaves a row alone when another job changes, though its links were built again', async () => {
      jobsStore.jobs = [job({ id: 'unchanged' }), job({ id: 'changing' })]
      const { wrapper: w } = await mountView()
      vi.mocked(jobDuration).mockClear()

      jobsStore.jobs = jobsStore.jobs.map((jobEntry) => ({
        ...jobEntry,
        to: { name: 'library-import', query: { rootFolder: '7' } },
        action: { ...jobEntry.action!, to: { name: 'library-import', query: { rootFolder: '7' } } },
        ...(jobEntry.id === 'changing' ? { message: 'Library Import · started at 10:41' } : {}),
      }))
      await w.vm.$nextTick()

      const drawnJobs = new Set(vi.mocked(jobDuration).mock.calls.map(([drawn]) => drawn.id))
      expect([...drawnJobs]).toEqual(['changing'])
    })

    it('draws a row again when only its link changed', async () => {
      jobsStore.jobs = [job()]
      const { wrapper: w } = await mountView()
      vi.mocked(jobDuration).mockClear()

      jobsStore.jobs = [
        { ...jobsStore.jobs[0]!, to: { name: 'library-import', query: { rootFolder: '8' } } },
      ]
      await w.vm.$nextTick()

      expect(vi.mocked(jobDuration)).toHaveBeenCalled()
    })

    // The memo keys of a row must not hide a change the row shows
    it('draws a row again when its status is the only thing that changed', async () => {
      jobsStore.jobs = [job({ status: 'failed', active: false, cancelable: false })]
      const { wrapper: w } = await mountView()
      expect(rows(w)[0]!.get('[data-testid="job-bar"]').attributes('data-state')).toBe('failed')

      jobsStore.jobs = [{ ...jobsStore.jobs[0]!, status: 'canceled' }]
      await w.vm.$nextTick()

      expect(rows(w)[0]!.get('[data-testid="job-bar"]').attributes('data-state')).toBe('canceled')
    })

    it('counts the duration of a running job as it goes', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
      vi.setSystemTime(new Date('2026-08-08T10:40:45Z'))
      jobsStore.jobs = [job({ startedAt: '2026-08-08T10:40:00Z' })]
      const { wrapper: w } = await mountView()

      expect(rows(w)[0]!.find('.col-finished').text()).toBe('-')
      expect(rows(w)[0]!.find('.col-duration').text()).toBe('45s')

      vi.advanceTimersByTime(1000 * 60)
      await w.vm.$nextTick()
      expect(rows(w)[0]!.find('.col-duration').text()).toBe('1m 45s')
    })
  })

  it('says what each job works on, after its name', async () => {
    jobsStore.jobs = [job()]
    const { wrapper: w } = await mountView()

    const cells = rows(w)[0]!.findAll(':scope > div')
    expect(cells[1]!.classes()).toContain('col-title')
    expect(cells[2]!.classes()).toContain('col-description')
    expect(cells[2]!.text()).toBe('Scan root dir: /media/audiobooks')
    expect(cells[2]!.attributes('title')).toBe('Scan root dir: /media/audiobooks')
  })

  it('filters on the description too', async () => {
    jobsStore.jobs = [
      job(),
      job({ id: 'b', title: 'Other', message: 'x', description: 'Scan root dir: /srv/other' }),
    ]
    const { wrapper: w } = await mountView()

    await w.find('input.filter-input').setValue('/srv/other')

    expect(rows(w)).toHaveLength(1)
  })
})
