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
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const routerPush = vi.hoisted(() => vi.fn())
vi.mock('vue-router', () => ({ useRouter: () => ({ push: routerPush }) }))

import LibraryImportScanHistory from '@/components/domain/audiobook/LibraryImportScanHistory.vue'
import type { LibraryImportScanTask } from '@/stores/libraryImport'
import { libraryImportScanJobEntryId, type JobEntry } from '@/stores/jobs'

const scan = (
  n: number,
  status: LibraryImportScanTask['status'] = 'done',
  extra: Partial<LibraryImportScanTask> = {},
): LibraryImportScanTask => ({
  jobExternalId: `job-${n}`,
  rootFolderId: n,
  folderName: `Folder ${n}`,
  folderPath: `/srv/${n}`,
  status,
  startedAt: '2026-10-21T10:40:00Z',
  finishedAt: status === 'running' || status === 'starting' ? null : '2026-10-21T10:42:00Z',
  error: null,
  errorReason: null,
  itemCount: status === 'done' ? 4 : null,
  ...extra,
})

const folderPage = (task: LibraryImportScanTask) => ({
  name: 'library-import',
  query: { rootFolder: String(task.rootFolderId) },
})

// The job of a scan, as the jobs store gives it: a link to its folder unless the scan is stale or
// has no results
function jobOf(task: LibraryImportScanTask, overrides: Partial<JobEntry> = {}): JobEntry {
  const active = ['starting', 'queued', 'running', 'canceling'].includes(task.status)
  const stale = overrides.stale ?? false
  const disabledReason =
    overrides.action?.disabledReason ??
    (stale
      ? 'Stale result: this scan was replaced by a more recent scan of the same folder'
      : task.status === 'failed'
        ? 'This scan has no results: it failed'
        : task.status === 'canceled'
          ? 'This scan has no results: it was canceled'
          : undefined)
  return {
    id: libraryImportScanJobEntryId(task.jobExternalId),
    kind: 'library-import-scan',
    title: 'title',
    description: 'description',
    message: 'message',
    status: active ? 'running' : task.status === 'starting' ? 'running' : (task.status as 'done'),
    active,
    cancelable: active,
    stale,
    icon: '',
    ...overrides,
    action: {
      label: active ? 'Follow job progress' : 'See job results',
      to: disabledReason ? undefined : folderPage(task),
      disabledReason,
    },
  }
}

function mountHistory(
  scans: LibraryImportScanTask[],
  jobs: JobEntry[] = scans.map((t) => jobOf(t)),
) {
  return mount(LibraryImportScanHistory, {
    props: { scans, jobs, folderName: (task: LibraryImportScanTask) => task.folderName ?? '' },
  })
}

const toggle = (wrapper: ReturnType<typeof mountHistory>) =>
  wrapper.get('[data-testid="scan-history-toggle"]')
const lines = (wrapper: ReturnType<typeof mountHistory>) =>
  wrapper.findAll('[data-testid="scan-history-item"]')

describe('LibraryImportScanHistory', () => {
  beforeEach(() => routerPush.mockReset())

  it('starts closed, offering to show the last 10 scans', () => {
    const wrapper = mountHistory([scan(1)])

    expect(toggle(wrapper).text()).toBe('Show scan history (last 10)')
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('false')
    expect(toggle(wrapper).attributes('aria-controls')).toBeUndefined()
    expect(toggle(wrapper).find('[data-testid="scan-history-arrow-down"]').exists()).toBe(true)
    expect(lines(wrapper)).toHaveLength(0)
  })

  it('says a scan the page settled by itself was, and a scan being canceled is canceling', async () => {
    const wrapper = mountHistory([
      scan(1, 'done', { resolvedAutomatically: 'started-after-wait' }),
      scan(2, 'canceling'),
    ])

    await toggle(wrapper).trigger('click')

    expect(lines(wrapper)[0]!.text()).toContain(
      'Settled automatically: started after the other scan',
    )
    expect(lines(wrapper)[1]!.text()).toContain('Canceling…')
    expect(lines(wrapper)[1]!.text()).not.toContain('Scanning…')
  })

  it('says a scan that waits for the user waits', async () => {
    const wrapper = mountHistory([
      scan(1, 'running', {
        waitingForUser: {
          reason: 'queued',
          blockedBy: { rootFolderPath: '/srv/9', startedAt: '2026-10-21T10:30:00Z' },
        },
      }),
    ])

    await toggle(wrapper).trigger('click')

    // The same words as the Jobs page's status
    expect(lines(wrapper)[0]!.text()).toContain('Waiting for you')
    expect(lines(wrapper)[0]!.text()).not.toContain('your choice')
  })

  it('says a scan queued behind a scan that ended waits for it to stop', async () => {
    const wrapper = mountHistory([scan(1, 'running', { waitingForStop: { endedAs: 'failed' } })])

    await toggle(wrapper).trigger('click')

    expect(lines(wrapper)[0]!.text()).toContain('Waiting for the failed scan to stop')
  })

  it('opens on a click, offering to hide them, and closes on the next', async () => {
    const wrapper = mountHistory([scan(1)])

    await toggle(wrapper).trigger('click')

    expect(toggle(wrapper).text()).toBe('Hide scan history (last 10)')
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('true')
    // It names the list it opens, which exists only while open
    const controlled = toggle(wrapper).attributes('aria-controls')
    expect(wrapper.find(`#${controlled}`).exists()).toBe(true)
    expect(toggle(wrapper).find('[data-testid="scan-history-arrow-up"]').exists()).toBe(true)
    expect(lines(wrapper)).toHaveLength(1)

    await toggle(wrapper).trigger('click')

    expect(toggle(wrapper).text()).toBe('Show scan history (last 10)')
    expect(lines(wrapper)).toHaveLength(0)
  })

  it('tags a scan with where it comes from, the one this browser started with nothing', async () => {
    const scans = [
      scan(1),
      scan(2, 'running', { joined: true }),
      scan(3, 'done', { startedElsewhere: true }),
    ]
    const wrapper = mountHistory(scans, [
      jobOf(scans[0]!),
      jobOf(scans[1]!, { origin: 'joined' }),
      jobOf(scans[2]!, { origin: 'elsewhere' }),
    ])

    await toggle(wrapper).trigger('click')

    const tagOf = (line: ReturnType<typeof lines>[number]) =>
      line.find('[data-testid="origin-tag"]')
    expect(tagOf(lines(wrapper)[0]!).exists()).toBe(false)
    expect(tagOf(lines(wrapper)[1]!).text()).toBe('Joined')
    expect(tagOf(lines(wrapper)[2]!).text()).toBe('Another browser')
  })

  // The tag sits after the link, so a screen reader listing the links would not hear it without this
  it('puts the tag of a scan in the accessible name of its link', async () => {
    const scans = [scan(1), scan(2, 'done', { joined: true })]
    const wrapper = mountHistory(scans, [jobOf(scans[0]!), jobOf(scans[1]!, { origin: 'joined' })])

    await toggle(wrapper).trigger('click')

    const linkOf = (line: ReturnType<typeof lines>[number]) =>
      line.get('[data-testid="scan-history-link"]')
    expect(linkOf(lines(wrapper)[0]!).attributes('aria-label')).toBeUndefined()
    const name = linkOf(lines(wrapper)[1]!).attributes('aria-label')
    expect(name).toContain('Folder 2')
    expect(name?.endsWith(', joined')).toBe(true)
  })

  it('says a scan was replaced by a scan of another browser', async () => {
    const scans = [
      scan(1, 'replaced', { replacedBy: 'job-2' }),
      scan(2, 'done', { startedElsewhere: true }),
      scan(3, 'replaced', { replacedBy: 'job-4' }),
      scan(4, 'done'),
    ]
    const wrapper = mountHistory(scans)

    await toggle(wrapper).trigger('click')

    expect(lines(wrapper)[0]!.text()).toContain('Replaced by a newer scan from another browser')
    expect(lines(wrapper)[2]!.text()).toContain('Replaced by a newer scan')
    expect(lines(wrapper)[2]!.text()).not.toContain('another browser')
  })

  it('lists the 10 latest scans, in the order given (newest first)', async () => {
    const wrapper = mountHistory(Array.from({ length: 12 }, (_, i) => scan(i + 1)))

    await toggle(wrapper).trigger('click')

    expect(lines(wrapper)).toHaveLength(10)
    expect(lines(wrapper)[0]!.text()).toContain('Folder 1')
    expect(lines(wrapper)[9]!.text()).toContain('Folder 10')
  })

  it('says how each scan ended, with its folder and time', async () => {
    const wrapper = mountHistory([
      scan(1, 'running'),
      scan(2, 'done'),
      scan(3, 'done', { itemCount: 1 }),
      scan(4, 'canceled'),
      scan(5, 'failed', { errorReason: 'folder-changed' }),
    ])

    await toggle(wrapper).trigger('click')
    const [running, done, single, canceled, failed] = lines(wrapper)

    expect(running!.text()).toContain('Folder 1')
    expect(running!.text()).toContain('Scanning')
    expect(done!.text()).toContain('Folder 2')
    expect(done!.text()).toContain('4 unmatched books')
    expect(single!.text()).toContain('1 unmatched book')
    expect(single!.text()).not.toContain('1 unmatched books')
    expect(canceled!.text()).toContain('Canceled')
    expect(failed!.text()).toContain('Failed: Folder changed during the scan')
    expect(failed!.get('[data-testid="scan-history-error"]').text()).toContain(
      'Files or folders changed while they were being read.',
    )
    const time = new Date('2026-10-21T10:42:00Z').toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    })
    expect(done!.text()).toContain(time)
  })

  it('says who canceled a canceled scan: this browser, or another one', async () => {
    const wrapper = mountHistory([
      scan(1, 'canceled', { errorReason: 'canceled-here' }),
      scan(2, 'canceled', { errorReason: 'canceled-elsewhere' }),
      scan(3, 'canceled', { errorReason: 'canceled-other-tab' }),
    ])

    await toggle(wrapper).trigger('click')
    const [here, elsewhere, otherTab] = lines(wrapper)

    expect(here!.text()).toContain('Canceled')
    expect(here!.text()).not.toContain('another browser')
    expect(elsewhere!.text()).toContain('Canceled from another browser')
    expect(otherTab!.text()).toContain('Canceled from another tab')
  })

  it('says the server never answered the start of a scan the page gave up on', async () => {
    const unanswered = scan(1, 'failed', { errorReason: 'start-unanswered' })
    const wrapper = mountHistory([unanswered])

    await toggle(wrapper).trigger('click')

    expect(lines(wrapper)[0]!.text()).toContain('Failed: Scan could not start')
    expect(lines(wrapper)[0]!.get('[data-testid="scan-history-error"]').text()).toContain(
      'did not answer the start of this scan',
    )
  })

  // The job is over for the page: the server's states for a scan that is gone say how
  it.each([
    ['replaced', 'Replaced by a newer scan'],
    ['expired', 'Results expired'],
  ] as const)('says what became of a %s scan', async (status, said) => {
    const wrapper = mountHistory([scan(1, status, { itemCount: 4 })])

    await toggle(wrapper).trigger('click')

    expect(lines(wrapper)[0]!.text()).toContain(said)
    expect(lines(wrapper)[0]!.text()).not.toContain('Canceled')
  })

  it.each([
    ['queued', 'Scanning…'],
    ['canceling', 'Canceling…'],
  ] as const)('shows a %s scan as still going', async (status, said) => {
    const wrapper = mountHistory([scan(1, status)])

    await toggle(wrapper).trigger('click')

    expect(lines(wrapper)[0]!.text()).toContain(said)
    expect(lines(wrapper)[0]!.text()).toContain('started at')
  })

  it('says when there are no scans yet', async () => {
    const wrapper = mountHistory([])

    await toggle(wrapper).trigger('click')

    expect(wrapper.get('[data-testid="scan-history-empty"]').text()).toBe('No scans yet')
  })

  describe('each line', () => {
    const link = (line: ReturnType<typeof lines>[number]) =>
      line.find('[data-testid="scan-history-link"]')

    it('leads to the folder of a running scan, or of a finished one that still has results', async () => {
      const running = scan(1, 'running')
      const done = scan(2, 'done')
      const wrapper = mountHistory([running, done])
      await toggle(wrapper).trigger('click')

      await link(lines(wrapper)[0]!).trigger('click')
      expect(routerPush).toHaveBeenLastCalledWith(folderPage(running))
      await link(lines(wrapper)[1]!).trigger('click')
      expect(routerPush).toHaveBeenLastCalledWith(folderPage(done))
    })

    it('is plain text, saying why, for a stale, failed or canceled scan', async () => {
      const stale = scan(1, 'done')
      const lost = scan(2, 'done')
      const failed = scan(3, 'failed')
      const canceled = scan(4, 'canceled')
      const wrapper = mountHistory(
        [stale, lost, failed, canceled],
        [
          jobOf(stale, { stale: true }),
          jobOf(lost, {
            stale: true,
            action: {
              label: 'See job results',
              disabledReason: 'Stale result: the server no longer has the results of this scan',
            },
          }),
          jobOf(failed),
          jobOf(canceled),
        ],
      )
      await toggle(wrapper).trigger('click')

      const [staleLine, lostLine, failedLine, canceledLine] = lines(wrapper)
      for (const line of [staleLine, lostLine, failedLine, canceledLine])
        expect(link(line!).exists()).toBe(false)
      const reasonOf = (line: typeof staleLine) => line!.get('.scan-history-text .disabled-reason')
      const tipOf = (line: typeof staleLine) => reasonShown(reasonOf(line))
      expect(tipOf(staleLine)).toContain('replaced by a more recent scan')
      expect(tipOf(lostLine)).toContain('no longer has the results')
      expect(tipOf(failedLine)).toBe('This scan has no results: it failed')
      expect(tipOf(canceledLine)).toBe('This scan has no results: it was canceled')
      // The keyboard reaches the reason, and a screen reader reads it once, after the folder's name and
      // how the scan ended
      for (const line of [staleLine, lostLine, failedLine, canceledLine]) {
        const reason = reasonOf(line)
        expect(reason.attributes('tabindex')).toBe('0')
        expect(reason.attributes('title')).toBeUndefined()
        expect(reason.attributes('aria-label')).toBe(
          `${reason.get('strong').text()}, ${reason.get('.scan-history-result').text()}, unavailable: ${tipOf(line)}`,
        )
      }
    })

    it('keeps the same element when the reason goes and the line leads to its folder', async () => {
      const done = scan(1, 'done')
      const wrapper = mountHistory([done], [jobOf(done, { stale: true })])
      await toggle(wrapper).trigger('click')
      const before = lines(wrapper)[0]!.get('.scan-history-text .disabled-reason').element

      await wrapper.setProps({ jobs: [jobOf(done)] })

      expect(link(lines(wrapper)[0]!).exists()).toBe(true)
      expect(lines(wrapper)[0]!.get('.scan-history-text .disabled-reason').element).toBe(before)
    })

    it('never offers a link with an unavailable name: a reason wins over a destination', async () => {
      const done = scan(1, 'done')
      // Both set, which the jobs store never builds: the line must still not offer the link
      const both: JobEntry = {
        ...jobOf(done),
        action: {
          kind: 'results',
          label: 'See job results',
          to: folderPage(done),
          disabledReason: 'Stale result: this scan was replaced by a more recent scan',
        },
      }
      const wrapper = mountHistory([done], [both])
      await toggle(wrapper).trigger('click')

      const line = lines(wrapper)[0]!
      expect(link(line).exists()).toBe(false)
      expect(line.get('.disabled-reason').attributes('aria-label')).toContain(', unavailable: ')
    })

    it('shows the phase of its job instead of an icon', async () => {
      const running = scan(1, 'running')
      const done = scan(2, 'done')
      const stale = scan(3, 'done')
      const wrapper = mountHistory(
        [running, done, stale],
        [jobOf(running), jobOf(done), jobOf(stale, { stale: true })],
      )
      await toggle(wrapper).trigger('click')

      expect(lines(wrapper).map((line) => line.get('[data-testid="job-phase"]').text())).toEqual([
        'In progress',
        'Finished',
        'Stale',
      ])
      expect(wrapper.find('.scan-history-icon').exists()).toBe(false)
    })

    it('follows its job as it changes', async () => {
      const running = scan(1, 'running')
      const wrapper = mountHistory([running])
      await toggle(wrapper).trigger('click')
      expect(lines(wrapper)[0]!.get('[data-testid="job-phase"]').text()).toBe('In progress')

      const done = {
        ...running,
        status: 'done' as const,
        itemCount: 2,
        finishedAt: '2026-10-21T10:42:00Z',
      }
      await wrapper.setProps({ scans: [done], jobs: [jobOf(done)] })
      expect(lines(wrapper)[0]!.get('[data-testid="job-phase"]').text()).toBe('Finished')
      expect(lines(wrapper)[0]!.text()).toContain('2 unmatched books')

      await wrapper.setProps({ jobs: [jobOf(done, { stale: true })] })
      expect(lines(wrapper)[0]!.get('[data-testid="job-phase"]').text()).toBe('Stale')
      expect(link(lines(wrapper)[0]!).exists()).toBe(false)
    })
  })
})
