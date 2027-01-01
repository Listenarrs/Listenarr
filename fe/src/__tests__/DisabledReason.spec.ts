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
import { flushPromises, mount } from '@vue/test-utils'
import { tipOf } from './support/reasonShown'
import DisabledReason from '@/components/ui/DisabledReason.vue'

function mountWith(reason: string | null | undefined, title = 'Cancel') {
  return mount(DisabledReason, {
    props: { reason, title },
    attrs: { 'data-testid': 'wrap', class: 'job-dismiss-wrap' },
    slots: {
      default: `<button :disabled="true">Cancel</button>`,
    },
  })
}

describe('DisabledReason: a disabled button that says why to the keyboard and screen readers', () => {
  // A title would be read a second time, as the group's description, next to its name
  it('shows the reason as a tooltip hidden from assistive technology, not as a title', () => {
    const wrapper = mountWith('The cancel is on its way')

    expect(wrapper.get('[data-testid="wrap"]').attributes('title')).toBeUndefined()
    const tip = tipOf(wrapper.element)!
    expect(tip.textContent).toBe('The cancel is on its way')
    expect(tip.getAttribute('aria-hidden')).toBe('true')
    // At the page's level, so no grid cell or modal cuts it
    expect(tip.parentElement).toBe(document.body)
    expect(wrapper.classes()).toContain('job-dismiss-wrap')
  })

  describe('the tooltip', () => {
    const VIEWPORT_WIDTH = 1000
    beforeEach(() => {
      vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(VIEWPORT_WIDTH)
    })
    afterEach(() => {
      vi.restoreAllMocks()
      document.body.innerHTML = ''
    })

    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect

    function mountAt(anchor: DOMRect, box: DOMRect) {
      const wrapper = mountWith('Wait for the scan', 'Cancel')
      vi.spyOn(wrapper.element, 'getBoundingClientRect').mockReturnValue(anchor)
      vi.spyOn(tipOf(wrapper.element)!, 'getBoundingClientRect').mockReturnValue(box)
      return wrapper
    }

    it('shows on hover and on the keyboard focus of the wrapper, and goes with them', async () => {
      const wrapper = mountWith('Wait for the scan', 'Cancel')
      const tip = tipOf(wrapper.element)!
      expect(tip.classList.contains('disabled-reason-tip--open')).toBe(false)

      await wrapper.trigger('mouseenter')
      expect(tip.classList.contains('disabled-reason-tip--open')).toBe(true)
      await wrapper.trigger('mouseleave')
      expect(tip.classList.contains('disabled-reason-tip--open')).toBe(false)

      await wrapper.trigger('focus')
      expect(tip.classList.contains('disabled-reason-tip--open')).toBe(true)
      await wrapper.trigger('blur')
      expect(tip.classList.contains('disabled-reason-tip--open')).toBe(false)
    })

    it('stands above the wrapper, from its left edge', async () => {
      const wrapper = mountAt(rect(100, 200, 40, 30), rect(0, 0, 150, 24))

      await wrapper.trigger('mouseenter')
      await flushPromises()

      const style = tipOf(wrapper.element)!.style
      expect(style.left).toBe('100px')
      expect(style.top).toBe(`${200 - 24 - 6}px`)
    })

    it('ends where the wrapper ends when it would pass the right edge of the viewport', async () => {
      const width = VIEWPORT_WIDTH
      const wrapper = mountAt(rect(width - 60, 200, 40, 30), rect(0, 0, 150, 24))

      await wrapper.trigger('mouseenter')
      await flushPromises()

      expect(tipOf(wrapper.element)!.style.left).toBe(`${width - 20 - 150}px`)
    })

    it('stands below the wrapper when there is no room above it', async () => {
      const wrapper = mountAt(rect(100, 10, 40, 30), rect(0, 0, 150, 24))

      await wrapper.trigger('mouseenter')
      await flushPromises()

      expect(tipOf(wrapper.element)!.style.top).toBe(`${10 + 30 + 6}px`)
    })
  })

  // The group is read once: "Cancel, unavailable: <reason>". The button inside carries no second
  // description of the same reason
  it('reaches the keyboard: the wrapper is a tab stop named by the action and the reason', () => {
    const wrapper = mountWith('The cancel is on its way')

    expect(wrapper.attributes('tabindex')).toBe('0')
    expect(wrapper.attributes('role')).toBe('group')
    expect(wrapper.attributes('aria-label')).toBe('Cancel, unavailable: The cancel is on its way')
  })

  it('says the reason once: no hidden copy of it, and the button is not described by it', () => {
    const wrapper = mountWith('The cancel is on its way')

    expect(wrapper.find('.visually-hidden').exists()).toBe(false)
    expect(wrapper.attributes('aria-labelledby')).toBeUndefined()
    expect(wrapper.get('button').attributes('aria-describedby')).toBeUndefined()
  })

  it('names the group by the reason alone when it has no action name', () => {
    const wrapper = mount(DisabledReason, { props: { reason: 'Not yet' } })

    expect(wrapper.attributes('aria-label')).toBe('Unavailable: Not yet')
  })

  describe('when the reason goes while the wrapper holds the focus', () => {
    afterEach(() => {
      document.body.innerHTML = ''
    })

    function focusedWrapper() {
      const wrapper = mount(DisabledReason, {
        props: { reason: 'Wait', title: 'Cancel' },
        slots: { default: '<button>Cancel</button>' },
        attachTo: document.body,
      })
      ;(wrapper.element as HTMLElement).focus()
      expect(document.activeElement).toBe(wrapper.element)
      return wrapper
    }

    it('moves the focus to the button it wraps, which is now enabled', async () => {
      const wrapper = focusedWrapper()

      await wrapper.setProps({ reason: null })
      await flushPromises()

      expect(document.activeElement).toBe(wrapper.get('button').element)
    })

    it('moves the focus to the next enabled control of its container when the button it wraps stays disabled', async () => {
      const container = mount(
        {
          components: { DisabledReason },
          props: ['reason'],
          template:
            '<div role="dialog"><button id="before">Back</button><DisabledReason :reason="reason" title="Save"><button disabled>Save</button></DisabledReason><button disabled>Skipped</button><button id="next">Close</button></div>',
        },
        { props: { reason: 'Wait' }, attachTo: document.body },
      )
      ;(container.get('.disabled-reason').element as HTMLElement).focus()

      await container.setProps({ reason: null })
      await flushPromises()

      expect(document.activeElement).toBe(container.get('#next').element)
    })

    it('skips, when it looks for a control, what is hidden, only for a script, or another wrapper', async () => {
      const container = mount(
        {
          components: { DisabledReason },
          props: ['reason'],
          template:
            '<div role="dialog"><DisabledReason :reason="reason" title="Save"><button disabled>Save</button></DisabledReason>' +
            '<button tabindex="-1">Script only</button><button hidden>Hidden</button>' +
            '<div aria-hidden="true"><button>Behind</button></div><button style="visibility: hidden">Invisible</button>' +
            '<button style="display: none">Gone</button>' +
            '<DisabledReason reason="Other"><button disabled>Other</button></DisabledReason>' +
            '<button id="next">Close</button></div>',
        },
        { props: { reason: 'Wait' }, attachTo: document.body },
      )
      ;(container.get('.disabled-reason').element as HTMLElement).focus()

      await container.setProps({ reason: null })
      await flushPromises()

      expect(document.activeElement).toBe(container.get('#next').element)
    })

    it('falls back to the dialog itself when nothing in it can take the focus', async () => {
      const container = mount(
        {
          components: { DisabledReason },
          props: ['reason'],
          template:
            '<div role="dialog" tabindex="-1"><DisabledReason :reason="reason" title="Save"><button disabled>Save</button></DisabledReason></div>',
        },
        { props: { reason: 'Wait' }, attachTo: document.body },
      )
      ;(container.get('.disabled-reason').element as HTMLElement).focus()

      await container.setProps({ reason: null })
      await flushPromises()

      expect(document.activeElement).toBe(container.get('[role="dialog"]').element)
    })

    it('leaves the focus where it is when the wrapper did not hold it', async () => {
      const wrapper = focusedWrapper()
      const other = document.createElement('input')
      document.body.appendChild(other)
      other.focus()

      await wrapper.setProps({ reason: null })

      expect(document.activeElement).toBe(other)
    })
  })

  it('is plain when the button waits for nothing: no tab stop, no text, the tooltip is the title', () => {
    for (const reason of [undefined, null, '']) {
      const wrapper = mountWith(reason, 'Cancel')

      expect(wrapper.attributes('tabindex')).toBeUndefined()
      expect(wrapper.attributes('role')).toBeUndefined()
      expect(wrapper.attributes('aria-label')).toBeUndefined()
      expect(wrapper.attributes('title')).toBe('Cancel')
    }
  })
})
