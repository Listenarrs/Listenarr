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
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import ManualBookForm from '@/components/domain/bookMatch/ManualBookForm.vue'
import ManualBookModal from '@/components/domain/bookMatch/ManualBookModal.vue'

const byTestId = (id: string) => `[data-testid="${id}"]`

describe('ManualBookForm', () => {
  it('starts from the initial values', () => {
    const wrapper = mount(ManualBookForm, {
      props: { formId: 'f', initial: { title: 'Season 3', authors: 'Matt Dinniman' } },
    })
    expect((wrapper.get(byTestId('manual-book-title')).element as HTMLInputElement).value).toBe(
      'Season 3',
    )
    expect((wrapper.get(byTestId('manual-book-authors')).element as HTMLInputElement).value).toBe(
      'Matt Dinniman',
    )
  })

  it('shows the errors and emits nothing while invalid', async () => {
    const wrapper = mount(ManualBookForm, { props: { formId: 'f' } })
    await wrapper.get('form').trigger('submit')
    expect(wrapper.text()).toContain('A title is required.')
    expect(wrapper.text()).toContain('At least one author is required.')
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  it('emits the normalized book', async () => {
    const wrapper = mount(ManualBookForm, { props: { formId: 'f' } })
    await wrapper.get(byTestId('manual-book-title')).setValue(' Season 3 ')
    await wrapper.get(byTestId('manual-book-authors')).setValue('Matt Dinniman')
    await wrapper.get(byTestId('manual-book-narrators')).setValue('Jeff Hays, Andrea Parsneau')
    await wrapper.get(byTestId('manual-book-year')).setValue('2025')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toEqual([
      [
        {
          title: 'Season 3',
          authors: ['Matt Dinniman'],
          narrators: ['Jeff Hays', 'Andrea Parsneau'],
          publishYear: '2025',
        },
      ],
    ])
  })
})

describe('ManualBookForm, every field', () => {
  it('emits all the fields', async () => {
    const wrapper = mount(ManualBookForm, { props: { formId: 'f' } })
    const fill = (id: string, v: string) => wrapper.get(byTestId(`manual-book-${id}`)).setValue(v)
    await fill('title', 'Season 3')
    await fill('subtitle', 'Tunnel')
    await fill('authors', 'Matt Dinniman')
    await fill('narrators', 'Jeff Hays, Andrea Parsneau')
    await fill('series', 'DCC')
    await fill('series-number', '3')
    await fill('year', '2025')
    await fill('language', 'English')
    await fill('image', 'https://example.com/c.jpg')
    await fill('description', 'A description')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toEqual([
      [
        {
          title: 'Season 3',
          subtitle: 'Tunnel',
          authors: ['Matt Dinniman'],
          narrators: ['Jeff Hays', 'Andrea Parsneau'],
          series: 'DCC',
          seriesNumber: '3',
          publishYear: '2025',
          language: 'English',
          description: 'A description',
          imageUrl: 'https://example.com/c.jpg',
        },
      ],
    ])
  })

  it('flags a bad year, focuses it and clears the error once corrected', async () => {
    const wrapper = mount(ManualBookForm, {
      attachTo: document.body,
      props: { formId: 'f', initial: { title: 'T', authors: 'A', publishYear: '25' } },
    })
    await wrapper.get('form').trigger('submit')
    await nextTick()
    const year = wrapper.get(byTestId('manual-book-year'))
    expect(wrapper.text()).toContain('A year has four digits')
    expect(year.attributes('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(year.element)
    await year.setValue('2025')
    expect(wrapper.text()).not.toContain('A year has four digits')
    expect(year.attributes('aria-invalid')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('ManualBookModal', () => {
  it('binds its submit button to the form', () => {
    const wrapper = mount(ManualBookModal, { props: { title: 'Enter details manually' } })
    const formId = wrapper.get('form').attributes('id')
    expect(formId).toBeTruthy()
    expect(wrapper.get(byTestId('manual-book-submit')).attributes('form')).toBe(formId)
  })

  it('passes the submitted book on and closes on cancel', async () => {
    const wrapper = mount(ManualBookModal, {
      props: {
        title: 'Enter details manually',
        initial: { title: 'S2', authors: 'Matt Dinniman' },
      },
    })
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toEqual([[{ title: 'S2', authors: ['Matt Dinniman'] }]])
    await wrapper.get(byTestId('manual-book-cancel')).trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('shows its note', () => {
    const wrapper = mount(ManualBookModal, {
      props: { title: 'Create', note: 'No duplicate check.' },
    })
    expect(wrapper.text()).toContain('No duplicate check.')
  })
})
