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
import { defineComponent, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import ResultsReveal from '@/components/ui/ResultsReveal.vue'
import { useResultsReveal } from '@/composables/useResultsReveal'
import { resultsReveal } from '@/utils/resultsReveal'

// The reveal of what a request answered: the content greyed out under a wheel while it waits, then a
// line over it that is readable and fades while the new content comes out of the grey
function show(props: Record<string, unknown> = {}) {
  return mount(ResultsReveal, {
    props,
    slots: { default: '<button data-testid="content">content</button>' },
  })
}

describe('ResultsReveal', () => {
  beforeEach(() => {
    resultsReveal.holdMs = 300
    resultsReveal.fadeMs = 200
  })
  afterEach(() => {
    resultsReveal.holdMs = 0
    resultsReveal.fadeMs = 0
  })

  it('shows its content as it is when nothing is waited for', () => {
    const wrapper = show()
    expect(wrapper.get('[data-testid="content"]').exists()).toBe(true)
    expect(wrapper.find('.results-reveal-pending').exists()).toBe(false)
    expect(wrapper.find('.results-reveal-revealing').exists()).toBe(false)
    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="results-reveal-found"]').exists()).toBe(false)
    expect(wrapper.attributes('aria-busy')).toBe('false')
  })

  it('greys the content out under a wheel with its line while it waits', () => {
    const wrapper = show({ pending: true, pendingText: 'Scanning Incoming…' })
    expect(wrapper.get('[data-testid="content"]').exists()).toBe(true)
    expect(wrapper.classes()).toContain('results-reveal-pending')
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.get('[data-testid="results-reveal-pending"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="results-reveal-pending-text"]').text()).toBe(
      'Scanning Incoming…',
    )
  })

  // The book search's markup as canary has it: the line's element is always there, empty or not
  it('shows the wheel with an empty line element when it has no line', () => {
    const wrapper = show({ pending: true })
    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="results-reveal-pending-text"]').text()).toBe('')
  })

  it.each([
    ['success', 'results-reveal-success'],
    ['warning', 'results-reveal-warning'],
  ])('reveals what was answered with a %s line', (tone, toneClass) => {
    const wrapper = show({
      revealing: true,
      revealText: 'Found 3 unmatched files',
      revealTone: tone,
    })
    expect(wrapper.classes()).toContain('results-reveal-revealing')
    expect(wrapper.attributes('aria-busy')).toBe('true')
    expect(wrapper.find('[data-testid="results-reveal-pending"]').exists()).toBe(false)
    const line = wrapper.get('[data-testid="results-reveal-found"]')
    expect(line.text()).toBe('Found 3 unmatched files')
    expect(line.classes()).toContain(toneClass)
  })

  it('waits before it reveals: the wheel wins while the content is still waited for', () => {
    const wrapper = show({
      pending: true,
      pendingText: 'wait',
      revealing: true,
      revealText: 'done',
    })
    expect(wrapper.classes()).not.toContain('results-reveal-revealing')
    expect(wrapper.find('[data-testid="results-reveal-found"]').exists()).toBe(false)
  })

  it('gives the timings of the reveal to its style', () => {
    const wrapper = show({ revealing: true, revealText: 'x' })
    const style = wrapper.attributes('style') ?? ''
    expect(style).toContain('--results-reveal-hold: 300ms')
    expect(style).toContain('--results-reveal-fade: 200ms')
  })

  // A page the user comes back to asks for a longer hold than the book search's
  it('gives the hold its owner asks for to its style, the timings otherwise', () => {
    const wrapper = show({ revealing: true, revealText: 'x', holdMs: 1500 })
    expect(wrapper.attributes('style')).toContain('--results-reveal-hold: 1500ms')
    expect(wrapper.attributes('style')).toContain('--results-reveal-fade: 200ms')
  })

  // Library Import: its dense rows would make the line hard to read, so the wheel and the line get
  // a card of their own; the book search keeps them over its results as they are
  it('gives the wheel and the line a backdrop only when asked', () => {
    expect(show({ pending: true, pendingText: 'x' }).classes()).not.toContain(
      'results-reveal-backdrop',
    )
    const waiting = show({ pending: true, pendingText: 'x', backdrop: true })
    expect(waiting.classes()).toContain('results-reveal-backdrop')
    expect(waiting.get('.results-reveal-card').text()).toContain('x')
    const revealed = show({ revealing: true, revealText: 'Found 1', backdrop: true })
    expect(revealed.get('.results-reveal-card').text()).toContain('Found 1')
  })

  // A line that only appears is often not announced: the region stays, its text changes. The book
  // search keeps canary's markup, with no region of its own
  it('announces its line in a live region that stays, when asked for a backdrop', async () => {
    const wrapper = show({ backdrop: true })
    const region = wrapper.get('[data-testid="results-reveal-live"]')
    expect(region.attributes('role')).toBe('status')
    expect(region.attributes('aria-live')).toBe('polite')
    expect(region.attributes('aria-atomic')).toBe('true')
    expect(region.text()).toBe('')

    await wrapper.setProps({ pending: true, pendingText: 'Scanning Incoming…' })
    expect(wrapper.get('[data-testid="results-reveal-live"]').text()).toBe('Scanning Incoming…')

    await wrapper.setProps({
      pending: false,
      pendingText: null,
      revealing: true,
      revealText: 'Newer scan results from another browser: 3 unmatched files',
    })
    expect(wrapper.get('[data-testid="results-reveal-live"]').text()).toBe(
      'Newer scan results from another browser: 3 unmatched files',
    )

    await wrapper.setProps({ revealing: false })
    expect(wrapper.get('[data-testid="results-reveal-live"]').text()).toBe('')
  })

  // A live region inside a busy element is held back by screen readers until the busy ends, by when
  // its line is gone: only the greyed content is busy, and it is out of reach of the keyboard
  it.each([
    ['waits', { pending: true, pendingText: 'Scanning Incoming…' }],
    ['reveals', { revealing: true, revealText: 'Found 3 unmatched files' }],
  ])('keeps its live region out of what is busy while it %s, and the content inert', (_, props) => {
    const wrapper = show({ backdrop: true, ...props })
    const live = wrapper.get('[data-testid="results-reveal-live"]').element
    expect(live.closest('[aria-busy="true"]')).toBeNull()
    const content = wrapper.get('[data-testid="content"]').element.closest('[aria-busy="true"]')
    expect(content).not.toBeNull()
    expect(content?.hasAttribute('inert')).toBe(true)
    expect(wrapper.get('[data-testid="content"]').element.closest('[inert]')).not.toBeNull()
  })

  it('leaves its content usable when nothing is waited for or revealed', () => {
    const wrapper = show({ backdrop: true })
    const content = wrapper.get('[data-testid="content"]').element
    expect(content.closest('[inert]')).toBeNull()
    expect(content.closest('[aria-busy="true"]')).toBeNull()
  })

  it('has no live region of its own without a backdrop', () => {
    const wrapper = show({ pending: true, pendingText: 'x' })
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
  })

  it('is named by its owner for the ids and classes it gives', () => {
    const wrapper = show({ name: 'match-results', pending: true, pendingText: 'x' })
    // Its own classes, and the ones its style reads
    expect(wrapper.classes()).toEqual(
      expect.arrayContaining(['match-results-pending', 'results-reveal-pending']),
    )
    expect(wrapper.find('[data-testid="match-results-pending"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="match-results-pending-text"]').exists()).toBe(true)
  })

  it('names the classes and ids of its reveal too', () => {
    const wrapper = show({ name: 'match-results', revealing: true, revealText: 'Found 2 results' })
    expect(wrapper.classes()).toEqual(
      expect.arrayContaining(['match-results-revealing', 'results-reveal-revealing']),
    )
    expect(wrapper.get('[data-testid="match-results-found"]').text()).toBe('Found 2 results')
  })
})

// A reveal lasts holdMs + fadeMs, then the content can be used again
describe('useResultsReveal', () => {
  const Host = defineComponent({
    components: { ResultsReveal },
    setup: () => ({ ...useResultsReveal() }),
    template:
      '<ResultsReveal :revealing="isRevealing" reveal-text="Found 1"><button>b</button></ResultsReveal>',
  })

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

  it('ends 500 ms after it starts', async () => {
    const wrapper = mount(Host)
    ;(wrapper.vm as unknown as { start: () => void }).start()
    await nextTick()
    expect(wrapper.find('[data-testid="results-reveal-found"]').exists()).toBe(true)
    vi.advanceTimersByTime(499)
    await nextTick()
    expect(wrapper.find('[data-testid="results-reveal-found"]').exists()).toBe(true)
    vi.advanceTimersByTime(1)
    await nextTick()
    expect(wrapper.find('[data-testid="results-reveal-found"]').exists()).toBe(false)
    expect(wrapper.classes()).not.toContain('results-reveal-revealing')
  })
})
