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
import { mount } from '@vue/test-utils'
import { resultsReveal } from '@/utils/resultsReveal'
import type { RunningScanConflict } from '@/stores/libraryImport'
import type { UnmatchedScanJobOutcome } from '@/services/unmatchedScanJob'

// The modal follows the scan running itself: each test ends it as it needs
const following = vi.hoisted(() => ({
  jobExternalId: null as string | null,
  onEnd: null as null | ((scanOutcome: UnmatchedScanJobOutcome) => void),
  stop: vi.fn(),
}))
vi.mock('@/services/unmatchedScanJob', () => ({
  followUnmatchedScanJob: (
    jobExternalId: string,
    onEnd: (scanOutcome: UnmatchedScanJobOutcome) => void,
  ) => {
    following.jobExternalId = jobExternalId
    following.onEnd = onEnd
    return following.stop
  },
}))

import LibraryImportRunningScanModal from '@/components/domain/audiobook/LibraryImportRunningScanModal.vue'

const RUNNING_SINCE = '2026-10-21T10:30:00Z'

const conflict = (status = 'Processing'): RunningScanConflict => ({
  jobExternalId: 'other-job',
  rootFolderId: 1,
  status,
  enqueuedAt: RUNNING_SINCE,
})

function mountModal(status = 'Processing') {
  return mount(LibraryImportRunningScanModal, {
    props: { conflict: conflict(status), folderName: 'Audiobooks A', folderPath: '/srv/1' },
    global: { stubs: { teleport: true } },
  })
}

// Its two answers: the plain one, then the other (danger while the scan runs)
const buttons = (wrapper: ReturnType<typeof mountModal>) => wrapper.findAll('.modal-footer button')
const detail = (wrapper: ReturnType<typeof mountModal>, label: string) =>
  wrapper
    .findAll('.running-scan-details dt')
    .find((term) => term.text() === label)
    ?.element.nextElementSibling?.textContent?.trim()

async function ends(wrapper: ReturnType<typeof mountModal>, scanOutcome: UnmatchedScanJobOutcome) {
  following.onEnd!(scanOutcome)
  await wrapper.vm.$nextTick()
}

describe('LibraryImportRunningScanModal', () => {
  beforeEach(() => {
    following.jobExternalId = null
    following.onEnd = null
    following.stop.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    resultsReveal.holdMs = 0
    resultsReveal.fadeMs = 0
  })

  it.each([
    ['Processing', 'Running'],
    ['Queued', 'Waiting'],
  ])('shows the %s scan running, and follows it', (status, shown) => {
    const wrapper = mountModal(status)

    expect(wrapper.text()).toContain('A scan of this folder is already running')
    expect(wrapper.text()).toContain('another tab or browser')
    expect(detail(wrapper, 'Folder')).toBe('Audiobooks A')
    expect(detail(wrapper, 'Path')).toBe('/srv/1')
    expect(detail(wrapper, 'Started')).toBe(
      new Date(RUNNING_SINCE).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    )
    expect(detail(wrapper, 'Status')).toBe(shown)
    expect(following.jobExternalId).toBe('other-job')
  })

  it('follows it, or cancels it and starts a new scan (the danger action), or is closed', async () => {
    const wrapper = mountModal()
    const [follow, replace] = buttons(wrapper)
    expect(follow!.text()).toBe('Follow this scan')
    expect(replace!.text()).toBe('Cancel it and start a new scan')
    expect(replace!.classes()).toContain('btn-danger')

    await follow!.trigger('click')
    await replace!.trigger('click')
    await wrapper.find('.close-btn').trigger('click')

    // Closed while it runs: the page follows it, the user chose not to start a new scan
    expect(wrapper.emitted('follow')).toHaveLength(2)
    expect(wrapper.emitted('replace')).toEqual([[{ cancelRunning: true }]])
    expect(wrapper.emitted('dismiss')).toBeUndefined()
  })

  it('reveals it is done as Repair reveals its results, then offers its results or a new scan', async () => {
    vi.useFakeTimers()
    resultsReveal.holdMs = 300
    resultsReveal.fadeMs = 200
    const wrapper = mountModal()

    await ends(wrapper, {
      kind: 'completed',
      response: { jobExternalId: 'other-job', status: 'Completed', items: [{}, {}, {}] } as never,
    })

    const revealLine = wrapper.find('[data-testid="running-scan-reveal"]')
    expect(revealLine.text()).toBe('Scan done: 3 unmatched books')
    expect(revealLine.attributes('role')).toBe('status')
    expect(buttons(wrapper).every((button) => button.attributes('disabled') !== undefined)).toBe(
      true,
    )

    await vi.advanceTimersByTimeAsync(500)

    expect(wrapper.find('[data-testid="running-scan-reveal"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('This scan is done')
    expect(detail(wrapper, 'Status')).toBe('Done')
    const [useResults, startNew] = buttons(wrapper)
    expect(useResults!.text()).toBe('Use its results')
    expect(startNew!.text()).toBe('Start a new scan')
    await useResults!.trigger('click')
    await startNew!.trigger('click')
    await wrapper.find('.close-btn').trigger('click')
    // Closed once done: its results are used
    expect(wrapper.emitted('follow')).toHaveLength(2)
    expect(wrapper.emitted('replace')).toEqual([[{ cancelRunning: false }]])
  })

  it.each([
    [
      'failed, with its reason',
      { kind: 'failed', error: 'boom', reason: 'folder-unavailable' },
      'This scan failed',
      'Folder became unavailable',
      'Failed',
    ],
    ['canceled', { kind: 'canceled' }, 'This scan was canceled', 'another tab', 'Canceled'],
    [
      'gone (replaced or expired)',
      { kind: 'failed', error: 'gone', reason: 'scan-lost' },
      'This scan is no longer available',
      'replaced by a newer scan of the folder, or expired',
      'Gone',
    ],
  ] as const)(
    'says once the scan is %s, and offers a new scan or nothing',
    async (_, scanOutcome, title, text, shownStatus) => {
      const wrapper = mountModal()

      await ends(wrapper, scanOutcome as UnmatchedScanJobOutcome)

      expect(wrapper.text()).toContain(title)
      expect(wrapper.text()).toContain(text)
      expect(detail(wrapper, 'Status')).toBe(shownStatus)
      const [cancel, startNew] = buttons(wrapper)
      expect(cancel!.text()).toBe('Cancel')
      expect(startNew!.text()).toBe('Start a new scan')
      await cancel!.trigger('click')
      await startNew!.trigger('click')
      await wrapper.find('.close-btn').trigger('click')
      // Nothing to use: closing only closes
      expect(wrapper.emitted('dismiss')).toHaveLength(2)
      expect(wrapper.emitted('follow')).toBeUndefined()
      expect(wrapper.emitted('replace')).toEqual([[{ cancelRunning: false }]])
    },
  )

  it('stops following the scan once closed', () => {
    const wrapper = mountModal()

    wrapper.unmount()

    expect(following.stop).toHaveBeenCalledTimes(1)
  })
})
