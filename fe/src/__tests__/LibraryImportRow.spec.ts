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
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import LibraryImportRow from '@/components/domain/audiobook/LibraryImportRow.vue'
import ManualBookModal from '@/components/domain/bookMatch/ManualBookModal.vue'
import { manualBookToSearchResult } from '@/utils/manualBook'
import { useLibraryImportStore, type LibraryImportItem } from '@/stores/libraryImport'

const season2: LibraryImportItem = {
  id: '/books/DCC S2/S2.m4b',
  fullPath: '/books/DCC S2/S2.m4b',
  sourceFiles: ['/books/DCC S2/S2.m4b'],
  folderPath: '/books/DCC S2',
  relativePath: 'DCC S2',
  folderName: 'DCC S2',
  detectedTitle: 'DCC Audio Immersion Tunnel Season 2',
  detectedAuthor: 'Matt Dinniman',
  format: 'M4B',
  fileCount: 1,
  selectedMatch: null,
  hasSearched: true,
  isSearching: false,
  selected: false,
}

function mountRow() {
  const store = useLibraryImportStore()
  store.items = { [season2.id]: { ...season2 } }
  const wrapper = mount(LibraryImportRow, {
    props: { item: store.items[season2.id]! },
    global: { stubs: { LibraryImportSearchModal: true } },
  })
  return { store, wrapper }
}

enableAutoUnmount(afterEach)

describe('LibraryImportRow manual entry', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    window.localStorage.clear()
  })

  it('opens the manual dialog pre-filled when Find Match hands over', async () => {
    const { wrapper } = mountRow()
    await wrapper.get('.btn-search-toggle').trigger('click')
    wrapper.findComponent({ name: 'LibraryImportSearchModal' }).vm.$emit('manual')
    await wrapper.vm.$nextTick()
    const dialog = wrapper.findComponent(ManualBookModal)
    expect(dialog.exists()).toBe(true)
    expect(dialog.props('initial')).toEqual({
      title: 'DCC Audio Immersion Tunnel Season 2',
      authors: 'Matt Dinniman',
      series: '',
    })
  })

  it('selects the entered book as a manual match', async () => {
    const { store, wrapper } = mountRow()
    await wrapper.get('.btn-search-toggle').trigger('click')
    wrapper.findComponent({ name: 'LibraryImportSearchModal' }).vm.$emit('manual')
    await wrapper.vm.$nextTick()
    wrapper
      .findComponent(ManualBookModal)
      .vm.$emit('submit', { title: 'DCC Season 2', authors: ['Matt Dinniman'] })
    await wrapper.vm.$nextTick()
    const match = store.items[season2.id]!.selectedMatch
    expect(match).toMatchObject({ title: 'DCC Season 2', asin: '', metadataSource: 'manual' })
    expect(store.items[season2.id]!.selected).toBe(true)
    expect(wrapper.findComponent(ManualBookModal).exists()).toBe(false)
  })

  it('marks a manual match', async () => {
    const { store, wrapper } = mountRow()
    store.selectMatch(
      season2.id,
      manualBookToSearchResult({ title: 'DCC Season 2', authors: ['Matt Dinniman'] }, 'manual-1'),
    )
    await wrapper.setProps({ item: store.items[season2.id]! })
    expect(wrapper.get('[data-testid="match-manual-badge"]').text()).toBe('Manual')
  })

  it('opens a manual match pre-filled with what was typed, not the scan', async () => {
    const { store, wrapper } = mountRow()
    store.selectMatch(
      season2.id,
      manualBookToSearchResult({
        title: 'DCC Season 2',
        authors: ['Matt Dinniman', 'Jane Doe'],
        narrators: ['Travis Baldree'],
        series: 'DCC Tunnel',
        seriesNumber: '2',
        publishYear: '2025',
        description: 'A story',
      }),
    )
    await wrapper.setProps({ item: store.items[season2.id]! })
    await wrapper.get('.btn-search-toggle').trigger('click')
    wrapper.findComponent({ name: 'LibraryImportSearchModal' }).vm.$emit('manual')
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(ManualBookModal).props('initial')).toMatchObject({
      title: 'DCC Season 2',
      authors: 'Matt Dinniman, Jane Doe',
      narrators: 'Travis Baldree',
      series: 'DCC Tunnel',
      seriesNumber: '2',
      publishYear: '2025',
      description: 'A story',
    })
  })
})
