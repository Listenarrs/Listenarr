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
import LibraryImportScanRunningModal from '@/components/domain/audiobook/LibraryImportScanRunningModal.vue'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

const runningScan = (
  status: LibraryImportScanTask['status'] = 'running',
): LibraryImportScanTask => ({
  jobExternalId: 'job-1',
  rootFolderId: 2,
  folderName: 'Folder 2',
  folderPath: '/srv/2',
  status,
  startedAt: '2026-10-21T10:40:00Z',
  finishedAt: null,
  error: null,
  itemCount: null,
})

function mountModal(status: LibraryImportScanTask['status'] = 'running', folderPath = '/srv/2') {
  return mount(LibraryImportScanRunningModal, {
    props: { scanTask: runningScan(status), folderName: 'Folder 2', folderPath },
    global: { stubs: { teleport: true } },
  })
}

describe('LibraryImportScanRunningModal', () => {
  it('shows the scan running: its folder, path, start time and status', () => {
    const wrapper = mountModal()

    const text = wrapper.text()
    expect(text).toContain('A scan is already running')
    expect(text).toContain('Folder 2')
    expect(text).toContain('/srv/2')
    expect(text).toContain(
      new Date('2026-10-21T10:40:00Z').toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    )
    expect(text).toContain('Running')
  })

  it.each([
    ['starting', 'Starting'],
    ['queued', 'Queued'],
    ['canceling', 'Canceling'],
    ['done', 'Done'],
    ['failed', 'Failed'],
    ['canceled', 'Canceled'],
    ['replaced', 'Replaced'],
    ['expired', 'Expired'],
    ['invalid', 'No longer known to the server'],
  ] as const)('says the scan is %s as it goes', async (status, shown) => {
    const wrapper = mountModal(status)

    expect(wrapper.text()).toContain(shown)
  })

  // A queued scan, or one whose cancel is on its way, is still going: not ended
  it.each(['queued', 'canceling'] as const)('does not say a %s scan has ended', (status) => {
    const wrapper = mountModal(status)

    expect(wrapper.text()).toContain('A scan is already running')
    expect(wrapper.text()).not.toContain('This scan has ended')
  })

  // It ended while the modal is open: no longer "running"; its results to show when it has some,
  // otherwise its folder (which says how it ended)
  it.each([
    ['done', 'Show its results'],
    ['failed', 'Show the folder'],
    ['canceled', 'Show the folder'],
    ['replaced', 'Show the folder'],
    ['expired', 'Show the folder'],
    ['invalid', 'Show the folder'],
  ] as const)('says the scan has ended once it is %s, and offers what it left', (status, offer) => {
    const wrapper = mountModal(status)

    expect(wrapper.text()).toContain('This scan has ended')
    expect(wrapper.text()).not.toContain('A scan is already running')
    expect(wrapper.text()).not.toContain('cancel it from its folder')
    expect(wrapper.findAll('.modal-footer button')[1]!.text()).toBe(offer)
  })

  // A folder removed since, its path not kept: a dash rather than nothing
  it('shows a dash for a path it does not know', () => {
    const wrapper = mountModal('running', '')

    const pathTerm = wrapper.findAll('dt').find((term) => term.text() === 'Path')!
    expect(pathTerm.element.nextElementSibling?.textContent?.trim()).toBe('-')
  })

  it('follows its results, or closes', async () => {
    const wrapper = mountModal()
    // Looked up again for each click: the footer's own buttons are re-drawn when the modal settles
    const button = (index: number) => wrapper.findAll('.modal-footer button')[index]!
    expect(button(1).text()).toBe('Follow its results')
    expect(button(0).text()).toBe('Close')

    await button(1).trigger('click')
    await button(0).trigger('click')

    expect(wrapper.emitted('follow')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
