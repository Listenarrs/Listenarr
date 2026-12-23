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
import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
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
    const tip = wrapper.get('.disabled-reason-tip')
    expect(tip.text()).toBe('The cancel is on its way')
    expect(tip.attributes('aria-hidden')).toBe('true')
    expect(wrapper.classes()).toContain('job-dismiss-wrap')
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
