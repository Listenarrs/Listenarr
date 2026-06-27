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
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import IndexerFormModal from '@/components/settings/IndexerFormModal.vue'
import { ModalFooter } from '@/components/feedback'
import { createIndexer, testIndexerDraft, updateIndexer } from '@/services/api'
import type { Indexer } from '@/types'

vi.mock('@/services/api', () => ({
  createIndexer: vi.fn(),
  testIndexerDraft: vi.fn().mockResolvedValue({ success: true }),
  updateIndexer: vi.fn(),
}))

describe('IndexerFormModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders API key input as PasswordInput for Newznab/Torznab', async () => {
    const wrapper = mount(IndexerFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingIndexer: null },
    })

    await wrapper.setProps({
      editingIndexer: {
        id: 1,
        name: 'Test Indexer',
        implementation: 'Newznab',
        url: 'https://example.test',
        apiKey: 'secret',
      } as unknown,
    })
    await wrapper.vm.$nextTick()

    // PasswordInput is a child component; assert it exists and its `modelValue` is populated
    const pwdComp = wrapper.findComponent({ name: 'PasswordInput' })
    expect(pwdComp.exists()).toBe(true)
    expect(pwdComp.props('modelValue')).toBe('secret')
  })

  it('uses the AudioBookBay default when switching from MyAnonamouse', async () => {
    const wrapper = mount(IndexerFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingIndexer: null },
    })

    await wrapper.get('#name').setValue('Test mirror')
    await wrapper.get('#implementation').setValue('MyAnonamouse')
    await wrapper.get('#implementation').setValue('AudioBookBay')
    const url = 'https://audiobookbay.lu'
    expect(wrapper.get<HTMLInputElement>('#url').element.value).toBe(url)
    wrapper.getComponent(ModalFooter).vm.$emit('test')
    await flushPromises()
    wrapper.getComponent(ModalFooter).vm.$emit('save')
    await flushPromises()

    const mirror = expect.objectContaining({ implementation: 'AudioBookBay', url })
    expect(testIndexerDraft).toHaveBeenLastCalledWith(mirror)
    expect(createIndexer).toHaveBeenLastCalledWith(mirror)
    wrapper.unmount()
  })

  it('clears a mirror when switching to a provider that needs its own URL', async () => {
    const wrapper = mount(IndexerFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingIndexer: null },
    })
    await wrapper.get('#implementation').setValue('AudioBookBay')
    await wrapper.get('#url').setValue('https://mirror.example.test/')
    await wrapper.get('#implementation').setValue('Newznab')
    expect(wrapper.get<HTMLInputElement>('#url').element.value).toBe('')
    wrapper.unmount()
  })

  it.each([true, false])(
    'keeps an existing mirror when loaded asynchronously = %s',
    async (later) => {
      const saved = {
        id: 12,
        name: 'Saved mirror',
        type: 'Torrent',
        implementation: 'AudioBookBay',
        url: 'https://mirror.example.test/books/',
      } as Indexer
      const wrapper = mount(IndexerFormModal, {
        global: { plugins: [createPinia()] },
        props: { visible: true, editingIndexer: later ? null : saved },
      })
      if (later) await wrapper.setProps({ editingIndexer: saved })

      expect(wrapper.get<HTMLInputElement>('#url').element.value).toBe(saved.url)
      wrapper.getComponent(ModalFooter).vm.$emit('test')
      await flushPromises()
      wrapper.getComponent(ModalFooter).vm.$emit('save')
      await flushPromises()

      const mirror = expect.objectContaining({ implementation: 'AudioBookBay', url: saved.url })
      expect(testIndexerDraft).toHaveBeenLastCalledWith(mirror)
      expect(updateIndexer).toHaveBeenLastCalledWith(saved.id, mirror)
      wrapper.unmount()
    },
  )

  it('tests and saves the selected AudioBookBay mirror without credentials, categories or RSS', async () => {
    const previous = {
      id: 7,
      name: 'Test Indexer',
      type: 'Usenet',
      implementation: 'Newznab',
      url: 'https://previous.example.test',
      apiKey: 'previous-key',
      categories: '3030,3040',
      additionalSettings: '{"token":"previous-token"}',
      enableRss: true,
    } as Indexer
    const wrapper = mount(IndexerFormModal, {
      global: { plugins: [createPinia()] },
      props: { visible: true, editingIndexer: previous },
    })

    expect(wrapper.get<HTMLInputElement>('#categories').element.value).toBe(previous.categories)
    await wrapper.get('#implementation').setValue('AudioBookBay')
    expect(wrapper.get<HTMLInputElement>('#url').element.value).toBe('https://audiobookbay.lu')
    await wrapper.get('#url').setValue('http://127.0.0.1:8181')
    await wrapper.get('#implementation').setValue('AudioBookBay')
    expect(wrapper.find('#apiKey').exists()).toBe(false)
    expect(wrapper.find('#categories').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Enable RSS')
    wrapper.getComponent(ModalFooter).vm.$emit('test')
    await flushPromises()
    wrapper.getComponent(ModalFooter).vm.$emit('save')
    await flushPromises()

    const mirror = expect.objectContaining({
      implementation: 'AudioBookBay',
      type: 'Torrent',
      url: 'http://127.0.0.1:8181',
      apiKey: '',
      categories: '',
      additionalSettings: '{}',
      enableRss: false,
    })
    expect(testIndexerDraft).toHaveBeenCalledWith(mirror)
    expect(updateIndexer).toHaveBeenCalledWith(previous.id, mirror)
    wrapper.unmount()
  })
})
