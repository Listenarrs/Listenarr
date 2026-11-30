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
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import AddNewView from '@/views/content/AddNewView.vue'
import ManualBookModal from '@/components/domain/bookMatch/ManualBookModal.vue'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useAddNewSearchStore } from '@/stores/addNewSearch'

// apiService and signalR are mocked centrally in test-setup.ts

describe('AddNewView manual entry', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    window.localStorage.clear()
    window.sessionStorage.clear()
    const { apiService } = (await import('@/services/api')) as unknown as {
      apiService: { getApplicationSettings?: Mock }
    }
    apiService.getApplicationSettings?.mockResolvedValue({})
  })

  async function mountView() {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/', component: { template: '<div />' } }],
    })
    const wrapper = mount(AddNewView, {
      global: { plugins: [pinia, router], stubs: { AddLibraryModal: true } },
    })
    await flushPromises()
    useRootFoldersStore().folders = [
      { id: 1, name: 'Books', path: '/books', isDefault: true },
    ] as never
    return wrapper
  }

  it('creates a book by hand and opens the add dialog with it', async () => {
    const wrapper = await mountView()
    await wrapper.get('[data-testid="add-new-manual-open"]').trigger('click')
    const dialog = wrapper.findComponent(ManualBookModal)
    expect(dialog.exists()).toBe(true)
    dialog.vm.$emit('submit', { title: 'DCC Season 3', authors: ['Matt Dinniman'] })
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      showAddLibraryModal: boolean
      selectedBookForLibrary: Record<string, unknown>
    }
    expect(vm.showAddLibraryModal).toBe(true)
    expect(vm.selectedBookForLibrary).toMatchObject({
      title: 'DCC Season 3',
      authors: ['Matt Dinniman'],
      asin: '',
      metadataSource: 'manual',
    })
    expect(wrapper.findComponent(ManualBookModal).exists()).toBe(false)
  })

  type View = {
    showAdvancedSearch: boolean
    advancedSearchParams: { title?: string; author?: string }
    searchType: string
    searchQuery: string
    errorMessage: string
    isSearching: boolean
  }

  async function openDialog(wrapper: Awaited<ReturnType<typeof mountView>>) {
    await wrapper.get('[data-testid="add-new-manual-open"]').trigger('click')
    return wrapper.findComponent(ManualBookModal)
  }

  it('ignores advanced params left over while the advanced panel is hidden', async () => {
    const wrapper = await mountView()
    const vm = wrapper.vm as unknown as View
    vm.showAdvancedSearch = false
    vm.advancedSearchParams = { title: 'Stale', author: 'Old Author' }
    vm.searchType = 'title'
    vm.searchQuery = 'Fresh Query'
    await flushPromises()

    expect((await openDialog(wrapper)).props('initial')).toEqual({
      title: 'Fresh Query',
      authors: '',
    })
  })

  it('prefills the author from an AUTHOR: query, not the title', async () => {
    const wrapper = await mountView()
    const vm = wrapper.vm as unknown as View
    vm.showAdvancedSearch = false
    vm.searchType = 'title'
    vm.searchQuery = 'AUTHOR: Matt Dinniman'
    await flushPromises()

    expect((await openDialog(wrapper)).props('initial')).toEqual({
      title: '',
      authors: 'Matt Dinniman',
    })
  })

  it.each([
    ['an ASIN', 'B0D1CVZ22J'],
    ['an ISBN', '9781234567897'],
    ['an ASIN: token', 'ASIN: B0D1CVZ22J'],
  ])('prefills nothing from %s search', async (_, query) => {
    const wrapper = await mountView()
    const vm = wrapper.vm as unknown as View
    vm.showAdvancedSearch = false
    vm.searchQuery = query
    await flushPromises()

    expect((await openDialog(wrapper)).props('initial')).toEqual({ title: '', authors: '' })
  })

  it('prefills the series from a SERIES: query, not the title', async () => {
    const wrapper = await mountView()
    const vm = wrapper.vm as unknown as View
    vm.showAdvancedSearch = false
    vm.searchQuery = 'SERIES: Foo'
    await flushPromises()

    expect((await openDialog(wrapper)).props('initial')).toEqual({
      title: '',
      authors: '',
      series: 'Foo',
    })
  })

  it('uses the advanced params while the advanced panel is shown', async () => {
    const wrapper = await mountView()
    const vm = wrapper.vm as unknown as View
    vm.showAdvancedSearch = true
    vm.advancedSearchParams = { title: 'Adv Title', author: 'Adv Author' }
    await flushPromises()

    expect((await openDialog(wrapper)).props('initial')).toEqual({
      title: 'Adv Title',
      authors: 'Adv Author',
    })
  })

  it('hides the hint while searching and while an error shows', async () => {
    const wrapper = await mountView()
    const vm = wrapper.vm as unknown as View
    expect(wrapper.find('[data-testid="add-new-manual-open"]').exists()).toBe(true)

    vm.errorMessage = 'Search failed'
    await flushPromises()
    expect(wrapper.find('[data-testid="add-new-manual-open"]').exists()).toBe(false)

    vm.errorMessage = ''
    useAddNewSearchStore().running = true
    await flushPromises()
    expect(wrapper.find('[data-testid="add-new-manual-open"]').exists()).toBe(false)
  })

  it('warns instead of opening the dialog when no root folder is configured', async () => {
    const wrapper = await mountView()
    useRootFoldersStore().folders = []
    await wrapper.get('[data-testid="add-new-manual-open"]').trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(ManualBookModal).exists()).toBe(false)
  })
})
