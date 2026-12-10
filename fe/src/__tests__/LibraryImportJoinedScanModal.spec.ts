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
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import LibraryImportJoinedScanModal from '@/components/domain/audiobook/LibraryImportJoinedScanModal.vue'
import { resultsReveal } from '@/utils/resultsReveal'
import type { JoinedScan, LibraryImportScanTask } from '@/stores/libraryImport'

const JOINED_AT = '2026-10-21T10:30:00Z'

const joinedScan = (status = 'Processing'): JoinedScan => ({
  jobExternalId: 'job-1',
  rootFolderId: 1,
  status,
  enqueuedAt: JOINED_AT,
})

const joinedTask = (
  status: LibraryImportScanTask['status'],
  extra: Partial<LibraryImportScanTask> = {},
): LibraryImportScanTask => ({
  jobExternalId: 'job-1',
  rootFolderId: 1,
  folderName: 'Audiobooks A',
  folderPath: '/srv/1',
  status,
  startedAt: '2026-10-21T10:40:00Z',
  finishedAt: status === 'running' ? null : '2026-10-21T10:42:00Z',
  error: null,
  itemCount: status === 'done' ? 3 : null,
  ...extra,
})

function mountModal(status = 'Processing', task = joinedTask('running')) {
  return mount(LibraryImportJoinedScanModal, {
    props: {
      joinedScan: joinedScan(status),
      joinedTask: task,
      folderName: 'Audiobooks A',
      folderPath: '/srv/1',
    },
    global: { stubs: { teleport: true } },
  })
}

// Its two answers: keep (or close), then the danger one
const buttons = (wrapper: ReturnType<typeof mountModal>) => wrapper.findAll('.modal-footer button')
const detail = (wrapper: ReturnType<typeof mountModal>, label: string) =>
  wrapper
    .findAll('.joined-scan-details dt')
    .find((term) => term.text() === label)
    ?.element.nextElementSibling?.textContent?.trim()

describe('LibraryImportJoinedScanModal', () => {
  afterEach(() => {
    vi.useRealTimers()
    resultsReveal.holdMs = 0
    resultsReveal.fadeMs = 0
  })

  it.each([
    ['Processing', 'Running'],
    ['Queued', 'Waiting'],
  ])('shows the scan a %s start joined, its folder, start time and status', (status, shown) => {
    const wrapper = mountModal(status)

    expect(wrapper.text()).toContain('This folder was already being scanned')
    expect(wrapper.text()).toContain('Your scan joined it instead of starting a new one.')
    expect(detail(wrapper, 'Folder')).toBe('Audiobooks A')
    expect(detail(wrapper, 'Path')).toBe('/srv/1')
    expect(detail(wrapper, 'Started')).toBe(
      new Date(JOINED_AT).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    )
    expect(detail(wrapper, 'Status')).toBe(shown)
  })

  it('keeps following it, or cancels it and starts a new scan (the danger action)', async () => {
    const wrapper = mountModal()
    const [keep, replace] = buttons(wrapper)
    expect(keep!.text()).toBe('Keep following it')
    expect(replace!.text()).toBe('Cancel it and start a new scan')
    expect(replace!.classes()).toContain('btn-danger')

    await keep!.trigger('click')
    await replace!.trigger('click')

    expect(wrapper.emitted('keep')).toHaveLength(1)
    expect(wrapper.emitted('replace')).toHaveLength(1)
  })

  it('reveals how the scan ended as Repair reveals its results, the actions held meanwhile', async () => {
    vi.useFakeTimers()
    resultsReveal.holdMs = 300
    resultsReveal.fadeMs = 200
    const wrapper = mountModal()

    await wrapper.setProps({ joinedTask: joinedTask('done') })

    const revealLine = wrapper.find('[data-testid="joined-scan-reveal"]')
    expect(revealLine.text()).toBe('Scan done: 3 unmatched books')
    expect(wrapper.find('.joined-scan-revealing').exists()).toBe(true)
    expect(buttons(wrapper).every((button) => button.attributes('disabled') !== undefined)).toBe(
      true,
    )

    await vi.advanceTimersByTimeAsync(500)

    expect(wrapper.find('[data-testid="joined-scan-reveal"]').exists()).toBe(false)
    expect(buttons(wrapper).every((button) => button.attributes('disabled') === undefined)).toBe(
      true,
    )
  })

  it.each([
    [
      'done',
      {},
      'This scan is done',
      'Close to see its results, or start a new scan of the folder: its results will then be stale.',
      'Done',
    ],
    [
      'failed',
      { error: 'boom', errorReason: 'folder-unavailable' },
      'This scan failed',
      'Close to see why, or start a new scan of the folder.',
      'Failed',
    ],
    [
      'canceled',
      {},
      'This scan was canceled',
      'Close to see why, or start a new scan of the folder.',
      'Canceled',
    ],
  ] as const)(
    'says once the scan is %s that the user can close or start a new scan',
    async (status, extra, title, text, shownStatus) => {
      const wrapper = mountModal()

      await wrapper.setProps({ joinedTask: joinedTask(status, extra) })

      expect(wrapper.text()).toContain(title)
      expect(wrapper.text()).toContain(text)
      expect(detail(wrapper, 'Status')).toBe(shownStatus)
      const [close, startNew] = buttons(wrapper)
      expect(close!.text()).toBe('Close')
      expect(startNew!.text()).toBe('Start a new scan')
      expect(startNew!.classes()).toContain('btn-danger')
      await close!.trigger('click')
      await startNew!.trigger('click')
      expect(wrapper.emitted('keep')).toHaveLength(1)
      expect(wrapper.emitted('replace')).toHaveLength(1)
    },
  )
})
