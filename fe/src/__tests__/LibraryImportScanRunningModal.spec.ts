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
import { mount } from '@vue/test-utils'
import { resultsReveal } from '@/utils/resultsReveal'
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

// The scan ends while the modal is open: it turns into "This scan has ended" with the reveal, the
// scan's details greyed out under the wheel until then
describe('LibraryImportScanRunningModal reveal', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resultsReveal.holdMs = 300
    resultsReveal.fadeMs = 200
  })
  afterEach(() => {
    vi.useRealTimers()
    resultsReveal.holdMs = 0
    resultsReveal.fadeMs = 0
  })

  const line = (wrapper: ReturnType<typeof mountModal>) =>
    wrapper.find('[data-testid="results-reveal-found"]')
  const buttons = (wrapper: ReturnType<typeof mountModal>) =>
    wrapper.findAll('.modal-footer button')

  it('greys the details out under the wheel with the line of the scan while it runs', () => {
    const wrapper = mountModal()

    expect(wrapper.get('[data-testid="results-reveal-pending-text"]').text()).toBe(
      'Scanning Folder 2…',
    )
    expect(wrapper.get('.scan-running-details').classes()).toContain('results-reveal-target')
    // The explanation of why Scan did nothing stays readable
    expect(wrapper.get('.scan-running-text').classes()).not.toContain('results-reveal-target')
    expect(wrapper.get('[data-testid="results-reveal"]').classes()).toContain(
      'results-reveal-backdrop',
    )
    expect(line(wrapper).exists()).toBe(false)
  })

  it.each([
    ['done', { itemCount: 3 }, 'Found 3 unmatched files', 'success'],
    ['done', { itemCount: 0 }, 'All files are in your library', 'success'],
    [
      'failed',
      { errorReason: 'folder-unavailable' },
      'Scan failed: Folder became unavailable',
      'warning',
    ],
    ['canceled', {}, 'Scan canceled', 'warning'],
    ['expired', {}, 'Results no longer available: the server no longer has them', 'warning'],
  ] as const)('reveals how it ended when it turns %s', async (status, extra, text, tone) => {
    const wrapper = mountModal()

    await wrapper.setProps({
      scanTask: { ...runningScan(status), finishedAt: '2026-10-21T10:42:00Z', ...extra },
    })

    expect(wrapper.text()).toContain('This scan has ended')
    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(false)
    expect(line(wrapper).text()).toBe(text)
    expect(line(wrapper).classes()).toContain(`results-reveal-${tone}`)
  })

  it('does not let its buttons be used until the reveal is over', async () => {
    const wrapper = mountModal()
    await wrapper.setProps({ scanTask: { ...runningScan('done'), itemCount: 1 } })

    await buttons(wrapper)[1]!.trigger('click')
    await buttons(wrapper)[0]!.trigger('click')
    expect(wrapper.emitted('follow')).toBeUndefined()
    expect(wrapper.emitted('close')).toBeUndefined()

    vi.advanceTimersByTime(500)
    await wrapper.vm.$nextTick()
    expect(line(wrapper).exists()).toBe(false)
    await buttons(wrapper)[1]!.trigger('click')
    expect(wrapper.emitted('follow')).toHaveLength(1)
  })

  // A button that looks usable and ignores the click is a trap: disabled, and it says why
  it('disables its buttons, saying why, until the reveal is over', async () => {
    const wrapper = mountModal()
    await wrapper.setProps({ scanTask: { ...runningScan('done'), itemCount: 1 } })

    for (const button of buttons(wrapper)) {
      expect(button.attributes('disabled')).toBeDefined()
      expect(reasonShown({ element: button.element.parentElement! })).toMatch(/results are shown/i)
    }

    vi.advanceTimersByTime(500)
    await wrapper.vm.$nextTick()
    for (const button of buttons(wrapper)) {
      expect(button.attributes('disabled')).toBeUndefined()
      expect(button.element.parentElement!.getAttribute('title')).toBeNull()
    }
  })

  // The buttons disable for the reveal, and a browser drops the focus of a button that disables: the
  // keyboard user would be left on the page behind the modal
  describe('the focus through the reveal', () => {
    const mountAttached = () =>
      mount(LibraryImportScanRunningModal, {
        props: { scanTask: runningScan('running'), folderName: 'Folder 2', folderPath: '/srv/2' },
        global: { stubs: { teleport: true } },
        attachTo: document.body,
      })
    const confirm = (wrapper: ReturnType<typeof mountAttached>) =>
      wrapper.get('.modal-footer [data-modal-save]').element as HTMLElement

    afterEach(() => {
      document.body.innerHTML = ''
    })

    it('returns to the confirm button once the reveal is over, when it was lost', async () => {
      const wrapper = mountAttached()
      confirm(wrapper).focus()
      await wrapper.setProps({ scanTask: { ...runningScan('done'), itemCount: 1 } })
      ;(document.activeElement as HTMLElement).blur()
      expect(document.activeElement).toBe(document.body)

      vi.advanceTimersByTime(500)
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()

      expect(document.activeElement).toBe(confirm(wrapper))
    })

    it('returns to the button that had the focus, Close included, not always to the confirm button', async () => {
      const wrapper = mountAttached()
      const close = wrapper.get('.modal-footer .cancel-button').element as HTMLElement
      close.focus()
      await wrapper.setProps({ scanTask: { ...runningScan('done'), itemCount: 1 } })
      ;(document.activeElement as HTMLElement).blur()

      vi.advanceTimersByTime(500)
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()

      // The footer is drawn again meanwhile: the button in the same place
      expect(document.activeElement).toBe(wrapper.get('.modal-footer .cancel-button').element)
    })

    // The place among the buttons is the last resort: a button that comes and goes moves it
    it.each([
      [
        'its mark (the confirm button)',
        (wrapper: ReturnType<typeof mountAttached>) => confirm(wrapper),
        '[data-modal-save]',
      ],
      [
        'its label (Close, which has no mark)',
        (wrapper: ReturnType<typeof mountAttached>) =>
          wrapper.get('.modal-footer .cancel-button').element as HTMLElement,
        '.cancel-button',
      ],
    ])(
      'finds the element that had the focus by %s, not by its place',
      async (_how, held, selector) => {
        const wrapper = mountAttached()
        // A button that comes before them while the reveal begins, and is gone when it ends: every place
        // among the buttons is then one off
        const extra = document.createElement('button')
        document.body.querySelector('[role="dialog"]')!.prepend(extra)
        held(wrapper).focus()
        await wrapper.setProps({ scanTask: { ...runningScan('done'), itemCount: 1 } })
        ;(document.activeElement as HTMLElement).blur()
        extra.remove()

        vi.advanceTimersByTime(500)
        await wrapper.vm.$nextTick()
        await wrapper.vm.$nextTick()

        // The dialog is drawn again too: looked up anew
        expect(document.activeElement).toBe(
          document.body.querySelector('[role="dialog"]')!.querySelector(selector),
        )
      },
    )

    it('does not take the focus when the modal never had it', async () => {
      const wrapper = mountAttached()
      await wrapper.setProps({ scanTask: { ...runningScan('done'), itemCount: 1 } })

      vi.advanceTimersByTime(500)
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()

      expect(document.activeElement).toBe(document.body)
    })
  })

  it('keeps its buttons enabled while the scan runs', () => {
    const wrapper = mountModal()

    for (const button of buttons(wrapper)) expect(button.attributes('disabled')).toBeUndefined()
  })

  it('reveals nothing for a scan that had ended when the modal opened', () => {
    const wrapper = mountModal('done')

    expect(line(wrapper).exists()).toBe(false)
    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(false)
  })
})
