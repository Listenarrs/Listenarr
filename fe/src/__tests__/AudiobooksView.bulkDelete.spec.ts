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
import BulkEditModal from '@/components/domain/collection/BulkEditModal.vue'
import DeleteConfirmationModal from '@/components/feedback/DeleteConfirmationModal.vue'
import RenamePreviewModal from '@/components/domain/organize/RenamePreviewModal.vue'
import RepairBooksModal from '@/components/domain/repair/RepairBooksModal.vue'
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
    series: 'Barsoom',
    asin: 'B008DFUGCQ',
    monitored: true,
  },
  {
    id: 2,
    title: 'The Wonderful Wizard of Oz',
    authors: ['L. Frank Baum'],
    series: 'Oz',
    asin: 'B007BR5KZA',
    monitored: false,
  },
  {
    id: 3,
    title: 'Twenty Thousand Leagues Under the Sea',
    authors: ['Jules Verne'],
    series: 'Captain Nemo',
    asin: 'B01FKWL15A',
    monitored: false,
  },
].map((book) => ({ files: [], brokenReasons: [], ...book }))

type Reply = { status: number; body: unknown }
const ok = (books: unknown[] = library): Reply => ({ status: 200, body: books })
const failure: Reply = { status: 500, body: { message: 'Server error' } }
const withBook = (id: number, change: Record<string, unknown>) =>
  library.map((book) => (book.id === id ? { ...book, ...change } : book))

const requests: Array<{ method: string; url: string }> = []
// Each GET /library takes the next queued reply; with none queued it gets the whole library
const libraryReplies: Array<Reply | Promise<Reply>> = []

const deletedIds = () =>
  requests
    .filter((r) => r.method === 'DELETE')
    .map((r) => Number(new URL(r.url, 'http://localhost').pathname.split('/').pop()))
    .sort()

const libraryGets = () =>
  requests.filter((r) => r.method === 'GET' && r.url.endsWith('/library')).length

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      requests.push({ method, url })
      const path = new URL(url, 'http://localhost').pathname
      let reply: Reply = { status: 200, body: [] }
      if (method === 'DELETE') {
        reply = { status: 200, body: { message: 'deleted', id: Number(path.split('/').pop()) } }
      } else if (path.endsWith('/library')) {
        reply = await (libraryReplies.shift() ?? ok())
      }
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

// Holds the next GET /library open until the returned function answers it
function holdLibraryReply() {
  let answer!: (reply: Reply) => void
  libraryReplies.push(new Promise<Reply>((resolve) => (answer = resolve)))
  return async (reply: Reply) => {
    answer(reply)
    await flushPromises()
  }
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
      stubs: [
        'BulkEditModal',
        'EditAudiobookModal',
        'CustomFilterModal',
        'CustomSelect',
        'RenamePreviewModal',
        'RepairBooksModal',
      ],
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

// The four bulk actions as the toolbar shows them; null when the button is absent
const bulkButtons = (wrapper: ReturnType<typeof mount>) =>
  ['Edit Selected', 'Organize Selected', 'Repair Selected', 'Delete Selected'].map(
    (label) => findToolbarButton(wrapper, label)?.text() ?? null,
  )

const bulkButtonsFor = (count: number) => [
  'Edit Selected',
  'Organize Selected',
  `Repair Selected (${count})`,
  `Delete Selected (${count})`,
]

const noBulkButtons = [null, null, null, null]

async function chooseFilter(wrapper: ReturnType<typeof mount>, label: string) {
  await wrapper.get('.filters-dropdown .trigger').trigger('click')
  const item = wrapper
    .findAll('.filters-dropdown .dropdown-item, .filters-dropdown .dropdown-item-main')
    .find((i) => i.text() === label)
  expect(item).toBeDefined()
  await item!.trigger('click')
  await flushPromises()
}

async function refresh(wrapper: ReturnType<typeof mount>) {
  await toolbarButton(wrapper, 'Refresh').trigger('click')
  await flushPromises()
}

const shownTitles = (wrapper: ReturnType<typeof mount>) =>
  library.filter((b) => wrapper.text().includes(b.title)).map((b) => b.id)

const selected = () => [...useLibraryStore().selectedIds].sort()

function carrySelection(ids: number[]) {
  const store = useLibraryStore()
  for (const id of ids) store.toggleSelection(id)
}

async function deleteSelectedAndConfirm(wrapper: ReturnType<typeof mount>) {
  await toolbarButton(wrapper, 'Delete Selected').trigger('click')
  await flushPromises()
  expect(confirmService.visible.value).toBe(true)
  const message = confirmService.message.value
  confirmService.confirm()
  await flushPromises()
  return message
}

beforeEach(() => {
  localStorage.clear()
  requests.length = 0
  libraryReplies.length = 0
  stubFetch()
  setActivePinia(createPinia())
})

afterEach(() => {
  confirmService.cancel()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('AudiobooksView Delete Selected with hidden selected books', () => {
  it('reaches the stubbed fetch through the real apiService', async () => {
    const wrapper = await mountView()

    expect(requests.some((r) => r.method === 'GET' && r.url.endsWith('/library'))).toBe(true)
    expect(useLibraryStore().audiobooks.map((b) => b.id)).toEqual([1, 2, 3])
    expect(shownTitles(wrapper)).toEqual([1, 2, 3])
  })

  it('deletes only the shown books after Select All, then a filter that hides one', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    expect(selected()).toEqual([1, 2, 3])

    await chooseFilter(wrapper, 'Unmonitored Only')
    expect(shownTitles(wrapper)).toEqual([2, 3])
    expect(selected()).toEqual([2, 3])
    const message = await deleteSelectedAndConfirm(wrapper)

    expect(deletedIds()).toEqual([2, 3])
    expect(message).toBe(
      'Are you sure you want to delete 2 audiobooks? This action cannot be undone.',
    )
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

  it('leaves out a book selected only after the confirmation opened', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Delete Selected').trigger('click')
    await flushPromises()
    expect(confirmService.message.value).toContain('delete 2 audiobooks?')

    // Book 1 stays deselected when shown again, so the store is seeded to select it
    await chooseFilter(wrapper, 'Reset filter')
    expect(shownTitles(wrapper)).toEqual([1, 2, 3])
    expect(selected()).toEqual([2, 3])
    useLibraryStore().toggleSelection(1)
    await flushPromises()
    expect(toolbarButton(wrapper, 'Delete Selected').text()).toBe('Delete Selected (3)')
    confirmService.confirm()
    await flushPromises()

    expect(deletedIds()).toEqual([2, 3])
  })

  it('hides the bulk actions but keeps Clear Selection when no selected book is shown', async () => {
    const wrapper = await mountView()
    await chooseFilter(wrapper, 'Unmonitored Only')
    // Pruning keeps the UI from leaving a hidden book selected, so the store is seeded
    useLibraryStore().toggleSelection(1)
    await flushPromises()

    expect(bulkButtons(wrapper)).toEqual(noBulkButtons)
    expect(findToolbarButton(wrapper, 'Select All')).toBeDefined()
    expect(confirmService.visible.value).toBe(false)
    expect(deletedIds()).toEqual([])
    await toolbarButton(wrapper, 'Clear Selection').trigger('click')
    expect(selected()).toEqual([])
  })

  it('shows the same count on Repair and Delete Selected when some selected books are hidden', async () => {
    const wrapper = await mountView()
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Select All').trigger('click')
    useLibraryStore().toggleSelection(1)
    await flushPromises()

    expect(selected()).toEqual([1, 2, 3])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(2))
    expect(findToolbarButton(wrapper, 'Select All')).toBeUndefined()
    expect(findToolbarButton(wrapper, 'Clear Selection')).toBeDefined()
  })

  it('updates the bulk action counts when the filter changes', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(3))

    await chooseFilter(wrapper, 'Unmonitored Only')
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(2))

    await chooseFilter(wrapper, 'Monitored Only')
    expect(shownTitles(wrapper)).toEqual([1])
    expect(bulkButtons(wrapper)).toEqual(noBulkButtons)
    expect(findToolbarButton(wrapper, 'Clear Selection')).toBeUndefined()

    await chooseFilter(wrapper, 'Reset filter')
    expect(bulkButtons(wrapper)).toEqual(noBulkButtons)
    expect(selected()).toEqual([])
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

describe('AudiobooksView bulk actions share the shown selection', () => {
  it('gives Edit, Organize, Repair and Delete the same targets', async () => {
    const wrapper = await mountView()
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Select All').trigger('click')
    // A hidden book left selected, which the UI no longer produces
    useLibraryStore().toggleSelection(1)
    await flushPromises()
    expect(selected()).toEqual([1, 2, 3])

    await toolbarButton(wrapper, 'Edit Selected').trigger('click')
    const edit = wrapper.getComponent(BulkEditModal)
    expect(edit.props('isOpen')).toBe(true)
    expect([...edit.props('selectedIds')].sort()).toEqual([2, 3])
    expect(edit.props('selectedCount')).toBe(2)

    await toolbarButton(wrapper, 'Organize Selected').trigger('click')
    const organize = wrapper.getComponent(RenamePreviewModal)
    expect(organize.props('visible')).toBe(true)
    expect([...organize.props('audiobookIds')!].sort()).toEqual([2, 3])

    await toolbarButton(wrapper, 'Repair Selected').trigger('click')
    const repair = wrapper.getComponent(RepairBooksModal)
    expect(repair.props('visible')).toBe(true)
    expect([...repair.props('audiobookIds')!].sort()).toEqual([2, 3])

    const message = await deleteSelectedAndConfirm(wrapper)
    expect(message).toContain('delete 2 audiobooks?')
    expect(message).toContain('1 other selected audiobook is not shown and will not be deleted.')
    expect(deletedIds()).toEqual([2, 3])
  })

  it('keeps the Bulk Edit targets and count it opened with', async () => {
    const wrapper = await mountView()
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Select All').trigger('click')
    await toolbarButton(wrapper, 'Edit Selected').trigger('click')

    await chooseFilter(wrapper, 'Reset filter')
    useLibraryStore().toggleSelection(1)
    await flushPromises()
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(3))

    const edit = wrapper.getComponent(BulkEditModal)
    expect([...edit.props('selectedIds')].sort()).toEqual([2, 3])
    expect(edit.props('selectedCount')).toBe(2)
  })
})

describe('AudiobooksView selection pruning', () => {
  it('deselects books a built-in filter hides and keeps them deselected when shown again', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')

    await chooseFilter(wrapper, 'Unmonitored Only')
    expect(selected()).toEqual([2, 3])

    await chooseFilter(wrapper, 'Reset filter')
    expect(shownTitles(wrapper)).toEqual([1, 2, 3])
    expect(selected()).toEqual([2, 3])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(2))
    expect(findToolbarButton(wrapper, 'Select All')).toBeUndefined()
  })

  it('deselects books a custom filter hides', async () => {
    localStorage.setItem(
      'listenarr.customFilters',
      JSON.stringify([
        {
          id: 'verne',
          label: 'Jules Verne',
          rules: [{ field: 'author', operator: 'contains', value: 'Verne' }],
        },
      ]),
    )
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')

    await chooseFilter(wrapper, 'Jules Verne')

    expect(shownTitles(wrapper)).toEqual([3])
    expect(selected()).toEqual([3])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(1))
  })

  it('deselects books the search hides', async () => {
    localStorage.setItem('listenarr.searchQuery', 'mars')
    carrySelection([1, 2, 3])
    const wrapper = await mountView()

    expect(shownTitles(wrapper)).toEqual([1])
    expect(selected()).toEqual([1])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(1))
  })

  it('deselects books without a card in the Series group', async () => {
    localStorage.setItem('listenarr.groupBy', 'series')
    libraryReplies.push(ok(withBook(2, { series: undefined })))
    carrySelection([1, 2, 3])
    const wrapper = await mountView()

    const cards = wrapper.findAll('.collection-card')
    expect(cards.map((card) => card.find('.series-count-badge').text())).toEqual(['1', '1'])
    expect(cards[0]!.text()).toContain('Barsoom')
    expect(cards[1]!.text()).toContain('Captain Nemo')
    expect(selected()).toEqual([1, 3])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(2))
  })

  it('deselects books without a card in the Authors group', async () => {
    localStorage.setItem('listenarr.groupBy', 'authors')
    libraryReplies.push(ok(withBook(2, { authors: [] })))
    carrySelection([1, 2, 3])
    const wrapper = await mountView()

    const authors = wrapper
      .findAll('[data-author-name]')
      .map((card) => card.attributes('data-author-name'))
    expect(authors.sort()).toEqual(['Edgar Rice Burroughs', 'Jules Verne'])
    expect(selected()).toEqual([1, 3])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(2))
  })

  it('clears the selection when the grouping changes', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')

    await wrapper.get('.group-btn').trigger('click')
    const series = wrapper.findAll('.group-menu .menu-item').find((i) => i.text() === 'Series')
    expect(series).toBeDefined()
    await series!.trigger('click')
    await flushPromises()

    expect(wrapper.findAll('.collection-card')).toHaveLength(3)
    expect(selected()).toEqual([])
    expect(bulkButtons(wrapper)).toEqual(noBulkButtons)
  })

  it('deselects a book a refresh takes out of the view', async () => {
    const wrapper = await mountView()
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Select All').trigger('click')
    expect(selected()).toEqual([2, 3])

    libraryReplies.push(ok(withBook(3, { monitored: true })))
    await refresh(wrapper)

    expect(shownTitles(wrapper)).toEqual([2])
    expect(selected()).toEqual([2])
    await deleteSelectedAndConfirm(wrapper)
    expect(deletedIds()).toEqual([2])
  })
})

describe('AudiobooksView selection while the library loads', () => {
  it('keeps a carried selection until the library has loaded, then prunes it', async () => {
    localStorage.setItem('listenarr.searchQuery', 'mars')
    carrySelection([1, 2, 3])
    const answer = holdLibraryReply()
    const wrapper = await mountView()

    expect(libraryGets()).toBe(1)
    expect(useLibraryStore().hasLoaded).toBe(false)
    expect(selected()).toEqual([1, 2, 3])
    expect(bulkButtons(wrapper)).toEqual(noBulkButtons)
    expect(findToolbarButton(wrapper, 'Select All')).toBeUndefined()
    expect(findToolbarButton(wrapper, 'Clear Selection')).toBeDefined()

    await answer(ok())

    expect(useLibraryStore().hasLoaded).toBe(true)
    expect(selected()).toEqual([1])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(1))
  })

  it('does not prune after a failed first fetch, and prunes once a retry loads', async () => {
    localStorage.setItem('listenarr.searchQuery', 'mars')
    carrySelection([1, 2, 3])
    libraryReplies.push(failure)
    const wrapper = await mountView()

    expect(libraryGets()).toBe(1)
    expect(useLibraryStore().error).not.toBeNull()
    expect(useLibraryStore().hasLoaded).toBe(false)
    expect(selected()).toEqual([1, 2, 3])
    expect(bulkButtons(wrapper)).toEqual(noBulkButtons)
    expect(findToolbarButton(wrapper, 'Clear Selection')).toBeDefined()

    await refresh(wrapper)

    expect(libraryGets()).toBe(2)
    expect(useLibraryStore().hasLoaded).toBe(true)
    expect(selected()).toEqual([1])
  })

  it('keeps pruning after a refresh fails once the library has loaded', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')

    libraryReplies.push(failure)
    await refresh(wrapper)
    expect(libraryGets()).toBe(2)
    expect(useLibraryStore().error).not.toBeNull()
    expect(useLibraryStore().hasLoaded).toBe(true)
    expect(wrapper.find('.error-state').exists()).toBe(true)
    expect(selected()).toEqual([1, 2, 3])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(3))

    await chooseFilter(wrapper, 'Unmonitored Only')
    expect(selected()).toEqual([2, 3])
  })

  it('clears a carried selection when the library is empty', async () => {
    carrySelection([1, 2])
    libraryReplies.push(ok([]))
    const wrapper = await mountView()

    expect(useLibraryStore().hasLoaded).toBe(true)
    expect(selected()).toEqual([])
    expect(bulkButtons(wrapper)).toEqual(noBulkButtons)
    expect(findToolbarButton(wrapper, 'Select All')).toBeUndefined()
    expect(findToolbarButton(wrapper, 'Clear Selection')).toBeUndefined()
  })

  it('prunes a selection carried from a collection page as soon as the view opens', async () => {
    const store = useLibraryStore()
    await store.fetchLibrary()
    expect(store.hasLoaded).toBe(true)
    localStorage.setItem('listenarr.searchQuery', 'mars')
    carrySelection([1, 2, 3])
    // The view fetches again on opening; held, so the pruning comes from the loaded library
    holdLibraryReply()
    const wrapper = await mountView()

    expect(libraryGets()).toBe(2)
    expect(selected()).toEqual([1])
    expect(bulkButtons(wrapper)).toEqual(bulkButtonsFor(1))
  })
})

describe('AudiobooksView bulk actions while the library is not on screen', () => {
  const actions = ['Edit Selected', 'Organize Selected', 'Repair Selected', 'Delete Selected']
  const disabled = (wrapper: ReturnType<typeof mount>, label: string) =>
    toolbarButton(wrapper, label).attributes('disabled') !== undefined

  it('disables Select All after a failed refresh', async () => {
    const wrapper = await mountView()
    libraryReplies.push(failure)
    await refresh(wrapper)

    expect(disabled(wrapper, 'Select All')).toBe(true)
    await toolbarButton(wrapper, 'Select All').trigger('click')
    expect(selected()).toEqual([])
  })

  it('disables the bulk actions after a failed refresh and keeps the selection', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    libraryReplies.push(failure)
    await refresh(wrapper)

    expect(actions.map((label) => disabled(wrapper, label))).toEqual([true, true, true, true])
    await toolbarButton(wrapper, 'Delete Selected').trigger('click')
    await flushPromises()
    expect(confirmService.visible.value).toBe(false)
    expect(selected()).toEqual([1, 2, 3])
  })

  it('disables the bulk actions while a refresh is loading', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    const answer = holdLibraryReply()
    await refresh(wrapper)

    expect(actions.map((label) => disabled(wrapper, label))).toEqual([true, true, true, true])
    await answer(ok())
    expect(actions.map((label) => disabled(wrapper, label))).toEqual([false, false, false, false])
  })

  it('deletes nothing when a refresh fails while the confirmation is open', async () => {
    const wrapper = await mountView()
    await toolbarButton(wrapper, 'Select All').trigger('click')
    await toolbarButton(wrapper, 'Delete Selected').trigger('click')
    await flushPromises()
    libraryReplies.push(failure)
    await useLibraryStore().fetchLibrary()
    await flushPromises()
    confirmService.confirm()
    await flushPromises()

    expect(deletedIds()).toEqual([])
    expect(selected()).toEqual([1, 2, 3])
  })

  it('deletes nothing from the single book dialog when a refresh fails while it is open', async () => {
    const wrapper = await mountView()
    await wrapper.get('[title="Delete"]').trigger('click')
    await flushPromises()
    libraryReplies.push(failure)
    await useLibraryStore().fetchLibrary()
    await flushPromises()
    const dialog = wrapper.getComponent(DeleteConfirmationModal)
    expect(dialog.props('visible')).toBe(true)
    dialog.vm.$emit('confirm')
    await flushPromises()

    expect(deletedIds()).toEqual([])
  })

  it('reconciles the kept selection after a successful retry', async () => {
    const wrapper = await mountView()
    await chooseFilter(wrapper, 'Unmonitored Only')
    await toolbarButton(wrapper, 'Select All').trigger('click')
    libraryReplies.push(failure)
    await refresh(wrapper)
    expect(selected()).toEqual([2, 3])

    libraryReplies.push(ok(withBook(3, { monitored: true })))
    await refresh(wrapper)

    expect(selected()).toEqual([2])
    expect(disabled(wrapper, 'Delete Selected')).toBe(false)
  })
})
