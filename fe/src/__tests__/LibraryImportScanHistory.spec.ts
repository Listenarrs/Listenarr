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
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import LibraryImportScanHistory from '@/components/domain/audiobook/LibraryImportScanHistory.vue'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

const scan = (
  n: number,
  status: LibraryImportScanTask['status'] = 'done',
  extra: Partial<LibraryImportScanTask> = {},
): LibraryImportScanTask => ({
  id: `scan-${n}`,
  jobId: `job-${n}`,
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

function mountHistory(scans: LibraryImportScanTask[]) {
  return mount(LibraryImportScanHistory, {
    props: { scans, folderName: (task: LibraryImportScanTask) => task.folderName ?? '' },
  })
}

const toggle = (wrapper: ReturnType<typeof mountHistory>) =>
  wrapper.get('[data-testid="scan-history-toggle"]')
const lines = (wrapper: ReturnType<typeof mountHistory>) =>
  wrapper.findAll('[data-testid="scan-history-item"]')

describe('LibraryImportScanHistory', () => {
  it('starts closed, offering to show the last 10 scans', () => {
    const wrapper = mountHistory([scan(1)])

    expect(toggle(wrapper).text()).toBe('Show scan history (10 last)')
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('false')
    expect(toggle(wrapper).find('[data-testid="scan-history-arrow-down"]').exists()).toBe(true)
    expect(lines(wrapper)).toHaveLength(0)
  })

  it('opens on a click, offering to hide them, and closes on the next', async () => {
    const wrapper = mountHistory([scan(1)])

    await toggle(wrapper).trigger('click')

    expect(toggle(wrapper).text()).toBe('Hide scan history (10 last)')
    expect(toggle(wrapper).attributes('aria-expanded')).toBe('true')
    expect(toggle(wrapper).find('[data-testid="scan-history-arrow-up"]').exists()).toBe(true)
    expect(lines(wrapper)).toHaveLength(1)

    await toggle(wrapper).trigger('click')

    expect(toggle(wrapper).text()).toBe('Show scan history (10 last)')
    expect(lines(wrapper)).toHaveLength(0)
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

  it('says when there are no scans yet', async () => {
    const wrapper = mountHistory([])

    await toggle(wrapper).trigger('click')

    expect(wrapper.get('[data-testid="scan-history-empty"]').text()).toBe('No scans yet')
  })
})
