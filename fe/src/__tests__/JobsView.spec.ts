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
// The duration cell is what a re-rendered row runs again: counting its calls counts the re-renders
vi.mock('@/utils/jobDisplay', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/jobDisplay')>()
  return { ...actual, jobDuration: vi.fn(actual.jobDuration) }
})

import JobsView from '@/views/system/JobsView.vue'
import { JOBS_MENU_READ_STORAGE_KEY, jobDuration } from '@/utils/jobDisplay'

function job(overrides: Partial<JobEntry> = {}): JobEntry {
  return {
    id: 'library-import-scan',
    kind: 'library-import-scan',
    title: 'Scanning Audiobooks A for unmatched files',
    description: 'Scan root dir: /media/audiobooks',
    message: 'Library Import · started at 10:40',
    status: 'running',
    active: true,
    startedAt: '2026-08-08T10:40:00Z',
    cancelable: true,
    stale: false,
    to: { name: 'library-import', query: { rootFolder: '7' } },
    action: {
      kind: 'follow',
      label: 'Follow job progress',
      to: { name: 'library-import', query: { rootFolder: '7' } },
    },
    icon: 'ph ph-folder-open',
    ...overrides,
  }
}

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

  it('asks the server which scans still have their results when it opens', async () => {
    jobsStore.checkScanResults.mockReset()

    await mountView()

    expect(jobsStore.checkScanResults).toHaveBeenCalledTimes(1)
  })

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

    it('tags a scan with where it comes from, next to its title and in its accessible names', async () => {
      jobsStore.jobs = [
        job({ id: 'own' }),
        job({ id: 'joined', origin: 'joined' }),
        job({ id: 'seen', origin: 'elsewhere' }),
      ]
      const { wrapper: w } = await mountView()

      const tags = rows(w).map((row) => row.find('[data-testid="origin-tag"]'))
      expect(tags.map((tag) => (tag.exists() ? tag.text() : null))).toEqual([
        null,
        'Joined',
        'Another browser',
      ])
      expect(rows(w)[1]!.get('.title-link').attributes('aria-label')).toBe(
        'Scanning Audiobooks A for unmatched files, joined',
      )
      expect(rows(w)[2]!.get('[data-testid="job-cancel"]').attributes('aria-label')).toBe(
        'Cancel Scanning Audiobooks A for unmatched files, another browser',
      )
    })

    it('tags each job with its phase', async () => {
      jobsStore.jobs = [
        job({ id: 'run' }),
        job({ id: 'done', status: 'done', active: false, cancelable: false }),
        job({ id: 'canceled', status: 'canceled', active: false, cancelable: false }),
        job({ id: 'failed', status: 'failed', active: false, cancelable: false }),
        job({ id: 'old', status: 'done', active: false, cancelable: false, stale: true }),
      ]
      const { wrapper: w } = await mountView()

      const tags = rows(w).map((row) => row.get('.col-phase [data-testid="job-phase"]'))
      expect(tags.map((tag) => tag.text())).toEqual([
        'In progress',
        'Finished',
        'Canceled',
        'Failed',
        'Stale',
      ])
      // Failed stands out (red)
      expect(tags[3]!.classes()).toContain('job-phase-tag--failed')
      // Canceled stands out (orange)
      expect(tags[2]!.classes()).toContain('job-phase-tag--canceled')
    })
  })

  it('lists every job with its details, start and status', async () => {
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
    expect(rows(w)[0]!.find('.status-badge').text()).toBe('Running')
    expect(rows(w)[0]!.find('.col-started').text()).not.toBe('')
    expect(rows(w)[1]!.find('.status-badge').text()).toBe('Failed')
    expect(rows(w)[1]!.find('.status-badge').classes()).toContain('failed')
  })

  it('shows a job waiting for the user under In progress, as "Waiting for you", with its link', async () => {
    jobsStore.jobs = [job({ id: 'wait', status: 'waiting' })]
    const { wrapper: w } = await mountView()

    expect(w.find('[data-testid="jobs-section"]').text()).toContain('In progress')
    expect(rows(w)[0]!.find('.status-badge').text()).toBe('Waiting for you')
    expect(rows(w)[0]!.find('.status-badge').classes()).toContain('waiting')
    expect(rows(w)[0]!.find('a.title-link').attributes('href')).toBe('/library-import?rootFolder=7')
  })

  it('shows a spinner for a running job, and a progress bar when it knows a percentage', async () => {
    jobsStore.jobs = [
      job(),
      job({ id: 'move-1', kind: 'move', title: 'Moving Dune', progress: 42, cancelable: false }),
    ]
    const { wrapper: w } = await mountView()

    expect(rows(w)[0]!.find('.col-progress .ph-spin').exists()).toBe(true)
    expect(rows(w)[0]!.find('.progress-fill').exists()).toBe(false)
    expect(rows(w)[1]!.find('.progress-fill').exists()).toBe(true)
    expect(rows(w)[1]!.text()).toContain('42%')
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
    expect(cancelButton.element.parentElement?.getAttribute('title')).toBe(
      'The cancel is on its way to the server',
    )
    await cancelButton.trigger('click')
    expect(jobsStore.cancel).not.toHaveBeenCalled()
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
    expect(dismiss.element.parentElement?.getAttribute('title')).toBe(reason)
    await dismiss.trigger('click')
    expect(jobsStore.dismiss).not.toHaveBeenCalled()
  })

  // Seen on this page, the jobs are read: the cog stops counting them
  it('marks the jobs of the cog read, those arriving while it is open too', async () => {
    jobsStore.notificationJobs = [job()]
    const { wrapper: w } = await mountView()
    const read = () => JSON.parse(sessionStorage.getItem(JOBS_MENU_READ_STORAGE_KEY) ?? '[]')

    expect(read()).toHaveLength(1)

    jobsStore.notificationJobs = [job(), job({ id: 'move-1', kind: 'move', title: 'Moving Dune' })]
    await w.vm.$nextTick()

    expect(read()).toHaveLength(2)
  })

  it('filters the jobs on their title and details', async () => {
    jobsStore.jobs = [
      job(),
      job({ id: 'move-1', kind: 'move', title: 'Moving Dune', message: 'Copying to /new' }),
    ]
    const { wrapper: w } = await mountView()

    await w.find('input.filter-input').setValue('copying')

    expect(rows(w)).toHaveLength(1)
    expect(rows(w)[0]!.text()).toContain('Moving Dune')
  })

  it('says when there are no jobs', async () => {
    const { wrapper: w } = await mountView()

    expect(rows(w)).toHaveLength(0)
    expect(w.text()).toContain('No jobs')
    // What the page lists for now: Library Import scans and library moves
    expect(w.text()).toContain('Library Import scans and library moves')
    expect(w.text()).not.toContain('deletes')
  })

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
      expect(actionButton(rows(w)[0]!).attributes('aria-label')).toBe('Follow job progress')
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

      expect(actionButton(rows(w)[1]!).attributes('aria-label')).toBe('See job results')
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
      expect(row.find('.col-action [title]').attributes('title')).toBe(reason)
      // Greyed, still the icon with its name; the reason is the tooltip
      expect(actionButton(row).attributes('aria-label')).toBe('See job results')
      expect(actionButton(row).find('svg').exists()).toBe(true)
      expect(row.find('a.title-link').exists()).toBe(false)
      expect(row.classes()).toContain('jobs-row--stale')
      await actionButton(row).trigger('click')
      expect(router.currentRoute.value.name).toBe('jobs')
    })

    it('has no button for a job without results to show', async () => {
      jobsStore.jobs = [job({ id: 'move-1', kind: 'move', action: undefined, cancelable: false })]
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
        'Progress',
        'Started',
        'Finished',
        'Duration',
        'Phase',
        'Status',
        '',
      ])
      expect(rows(w)[0]!.find('.col-finished').text()).not.toBe('-')
      expect(rows(w)[0]!.find('.col-duration').text()).toBe('2m 05s')
    })

    it('shows no duration when the start is unknown', async () => {
      jobsStore.jobs = [
        job({ id: 'move-1', kind: 'move', startedAt: undefined, action: undefined }),
      ]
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

    // The memo keys of a row must not hide a change the row shows
    it('draws a row again when its status is the only thing that changed', async () => {
      jobsStore.jobs = [job({ status: 'queued' })]
      const { wrapper: w } = await mountView()
      expect(rows(w)[0]!.find('.status-badge').text()).toBe('Queued')

      jobsStore.jobs = [{ ...jobsStore.jobs[0]!, status: 'waiting' }]
      await w.vm.$nextTick()

      expect(rows(w)[0]!.find('.status-badge').text()).toBe('Waiting for you')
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
