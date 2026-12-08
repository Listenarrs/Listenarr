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
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import AudiobooksView from '@/views/library/AudiobooksView.vue'
import { useLibraryStore } from '@/stores/library'
import confirmService from '@/composables/confirmService'

// The real apiService, so Delete Selected is read off the DELETE requests it sends; only fetch
// is stubbed. test-setup.ts mocks this module for every spec.
vi.unmock('@/services/api')

const library = [
  {
    id: 1,
    title: 'A Princess of Mars',
    authors: ['Edgar Rice Burroughs'],
    asin: 'B008DFUGCQ',
    monitored: true,
  },
  {
    id: 2,
    title: 'The Wonderful Wizard of Oz',
    authors: ['L. Frank Baum'],
    asin: 'B007BR5KZA',
    monitored: false,
  },
  {
    id: 3,
    title: 'Twenty Thousand Leagues Under the Sea',
    authors: ['Jules Verne'],
    asin: 'B01FKWL15A',
    monitored: false,
  },
].map((book) => ({ files: [], brokenReasons: [], ...book }))

const requests: Array<{ method: string; url: string }> = []

const deletedIds = () =>
  requests
    .filter((r) => r.method === 'DELETE')
    .map((r) => Number(new URL(r.url, 'http://localhost').pathname.split('/').pop()))
    .sort()

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      requests.push({ method, url })
      const path = new URL(url, 'http://localhost').pathname
      let body: unknown = []
      if (method === 'DELETE') body = { message: 'deleted', id: Number(path.split('/').pop()) }
      else if (path.endsWith('/library')) body = library
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

async function mountView() {
  ;(globalThis as unknown as Record<string, unknown>).ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/audiobooks', name: 'audiobooks', component: AudiobooksView }],
  })
  await router.push('/audiobooks')
  await router.isReady()
  const wrapper = mount(AudiobooksView, {
    global: {
      plugins: [router],
      stubs: ['BulkEditModal', 'EditAudiobookModal', 'CustomFilterModal', 'CustomSelect'],
    },
  })
  await flushPromises()
  return wrapper
}

const findToolbarButton = (wrapper: ReturnType<typeof mount>, label: string) =>
  wrapper.findAll('button.toolbar-btn').find((b) => b.text().startsWith(label))

const toolbarButton = (wrapper: ReturnType<typeof mount>, label: string) => {
  const button = findToolbarButton(wrapper, label)
  expect(button).toBeDefined()
  return button!
}

async function chooseFilter(wrapper: ReturnType<typeof mount>, label: string) {
  await wrapper.get('.filters-dropdown .trigger').trigger('click')
  const item = wrapper.findAll('.filters-dropdown .dropdown-item').find((i) => i.text() === label)
  expect(item).toBeDefined()
  await item!.trigger('click')
  await flushPromises()
}

const shownTitles = (wrapper: ReturnType<typeof mount>) =>
  library.filter((b) => wrapper.text().includes(b.title)).map((b) => b.id)

async function deleteSelectedAndConfirm(wrapper: ReturnType<typeof mount>) {
  await toolbarButton(wrapper, 'Delete Selected').trigger('click')
  await flushPromises()
  expect(confirmService.visible.value).toBe(true)
  const message = confirmService.message.value
  confirmService.confirm()
  await flushPromises()
  return message
}

describe('AudiobooksView Delete Selected with hidden selected books', () => {
  beforeEach(() => {
    localStorage.clear()
    requests.length = 0
    stubFetch()
    setActivePinia(createPinia())
  })

  afterEach(() => {
    confirmService.cancel()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('reaches the stubbed fetch through the real apiService', async () => {
    const wrapper = await mountView()

    expect(requests.some((r) => r.method === 'GET' && r.url.endsWith('/library'))).toBe(true)
    expect(useLibraryStore().audiobooks.map((b) => b.id)).toEqual([1, 2, 3])
    expect(shownTitles(wrapper)).toEqual([1, 2, 3])
  })

  it('deletes only the shown books after Select All, then a filter that hides one', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    expect([...useLibraryStore().selectedIds].sort()).toEqual([1, 2, 3])

    await chooseFilter(wrapper, 'Unmonitored Only')
    expect(shownTitles(wrapper)).toEqual([2, 3])
    const message = await deleteSelectedAndConfirm(wrapper)

    expect(deletedIds()).toEqual([2, 3])
    expect(message).toContain('delete 2 audiobooks?')
    expect(message).toContain('1 other selected audiobook is not shown and will not be deleted.')
  })

  it('deletes only the shown books of a selection made on a collection page', async () => {
    const store = useLibraryStore()
    for (const book of library) store.toggleSelection(book.id)
    const wrapper = await mountView()
    expect(store.selectedIds.size).toBe(3)

    await chooseFilter(wrapper, 'Unmonitored Only')
    expect(shownTitles(wrapper)).toEqual([2, 3])
    const message = await deleteSelectedAndConfirm(wrapper)

    expect(deletedIds()).toEqual([2, 3])
    expect(message).toContain('delete 2 audiobooks?')
  })

  it('leaves out a book hidden while the confirmation is open', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    await toolbarButton(wrapper, 'Delete Selected').trigger('click')
    await flushPromises()
    expect(confirmService.message.value).toContain('delete 3 audiobooks?')

    await chooseFilter(wrapper, 'Unmonitored Only')
    confirmService.confirm()
    await flushPromises()

    expect(deletedIds()).toEqual([2, 3])
  })

  it('leaves out a book shown only after the confirmation opened', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Delete Selected').trigger('click')
    await flushPromises()
    expect(confirmService.message.value).toContain('delete 2 audiobooks?')

    await chooseFilter(wrapper, 'Reset filter')
    expect(shownTitles(wrapper)).toEqual([1, 2, 3])
    expect(useLibraryStore().selectedIds.size).toBe(3)
    confirmService.confirm()
    await flushPromises()

    expect(deletedIds()).toEqual([2, 3])
  })

  it('hides Delete Selected and deletes nothing when no selected book is shown', async () => {
    const store = useLibraryStore()
    store.toggleSelection(1)
    const wrapper = await mountView()
    expect(toolbarButton(wrapper, 'Delete Selected').text()).toBe('Delete Selected (1)')

    await chooseFilter(wrapper, 'Unmonitored Only')

    expect(findToolbarButton(wrapper, 'Delete Selected')).toBeUndefined()
    expect(toolbarButton(wrapper, 'Repair Selected').text()).toBe('Repair Selected (1)')
    expect(toolbarButton(wrapper, 'Edit Selected').exists()).toBe(true)
    expect(toolbarButton(wrapper, 'Organize Selected').exists()).toBe(true)
    expect(toolbarButton(wrapper, 'Clear Selection').exists()).toBe(true)
    expect(confirmService.visible.value).toBe(false)
    expect(deletedIds()).toEqual([])
    expect(store.selectedIds.size).toBe(1)
  })

  it('counts only the shown selected books on Delete Selected', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    await chooseFilter(wrapper, 'Unmonitored Only')

    expect(shownTitles(wrapper)).toEqual([2, 3])
    expect(toolbarButton(wrapper, 'Delete Selected').text()).toBe('Delete Selected (2)')
    expect(toolbarButton(wrapper, 'Repair Selected').text()).toBe('Repair Selected (3)')
  })

  it('updates the Delete Selected count when the filter changes', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    const label = () => toolbarButton(wrapper, 'Delete Selected').text()
    expect(label()).toBe('Delete Selected (3)')

    await chooseFilter(wrapper, 'Unmonitored Only')
    expect(label()).toBe('Delete Selected (2)')

    await chooseFilter(wrapper, 'Monitored Only')
    expect(shownTitles(wrapper)).toEqual([1])
    expect(label()).toBe('Delete Selected (1)')

    await chooseFilter(wrapper, 'Reset filter')
    expect(label()).toBe('Delete Selected (3)')
    expect(toolbarButton(wrapper, 'Repair Selected').text()).toBe('Repair Selected (3)')
  })

  it('keeps the plain message when every selected book is shown', async () => {
    const wrapper = await mountView()
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Select All').trigger('click')

    const message = await deleteSelectedAndConfirm(wrapper)

    expect(deletedIds()).toEqual([2, 3])
    expect(message).toBe(
      'Are you sure you want to delete 2 audiobooks? This action cannot be undone.',
    )
  })
})
