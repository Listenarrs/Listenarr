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
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiService } from '@/services/api'
import type { SearchResult } from '@/types'
import { useLibraryImportStore, type LibraryImportItem } from '@/stores/libraryImport'
import LibraryImportSearchModal from '@/components/domain/audiobook/LibraryImportSearchModal.vue'

const getProtectedImageSrc = vi.fn(() => 'https://example.com/protected.jpg')

vi.mock('@/composables/useProtectedImages', () => ({
  useProtectedImages: () => ({
    getProtectedImageSrc,
  }),
}))

const alchemised = {
  id: 'C:\\incoming\\Alchemised.m4b',
  fullPath: 'C:\\incoming\\Alchemised.m4b',
  sourceFiles: ['C:\\incoming\\Alchemised.m4b'],
  folderPath: 'C:\\incoming',
  relativePath: 'Alchemised',
  folderName: 'Alchemised',
  detectedTitle: 'Alchemised',
  detectedAuthor: 'SenLinYu',
  format: 'M4B',
  fileCount: 1,
  selectedMatch: null,
  hasSearched: false,
  isSearching: false,
  selected: false,
}

const primalHunter = {
  ...alchemised,
  id: '/incoming/PH4/01.mp3',
  fullPath: '/incoming/PH4/01.mp3',
  sourceFiles: ['/incoming/PH4/01.mp3'],
  folderPath: '/incoming/PH4',
  relativePath: 'PH4',
  folderName: 'Primal Hunter 4',
  detectedTitle: 'The Primal Hunter 4',
  detectedAuthor: 'Zogarth',
  format: 'MP3',
}

const primalHunter4 = {
  asin: 'B0BK9W82PQ',
  title: 'Primal Hunter 4',
  authors: [{ name: 'Zogarth' }],
} as unknown as SearchResult

function mountModal(item: LibraryImportItem = alchemised) {
  return mount(LibraryImportSearchModal, { props: { item } })
}

function field(wrapper: ReturnType<typeof mountModal>, testId: string) {
  return wrapper.get(`[data-testid="${testId}"]`)
}

const metadata = vi.fn()
const library = vi.fn()

// The metadata endpoint's answer for an ASIN the region doesn't sell
const notFound = () => Promise.reject(Object.assign(new Error('Not found'), { status: 404 }))

describe('LibraryImportSearchModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    vi.spyOn(apiService, 'getApplicationSettings').mockResolvedValue({
      defaultSearchRegion: 'fr',
    } as unknown as Awaited<ReturnType<typeof apiService.getApplicationSettings>>)
    vi.spyOn(apiService, 'advancedSearch').mockResolvedValue([
      {
        asin: 'B000APXZHK',
        title: 'Alchemised',
        imageUrl: '/api/v1/images/B000APXZHK',
        authors: [{ name: 'SenLinYu' }],
      } as unknown as SearchResult,
    ])
    Object.assign(apiService, { getLibrary: library })
    library.mockResolvedValue([])
    // Add New's ASIN search goes through the metadata endpoint (missing from the shared API mock)
    Object.assign(apiService, { getAudibleMetadata: metadata })
    metadata.mockImplementation(async (asin: string) => ({
      metadata: { asin, title: 'Alchemised', authors: [{ name: 'SenLinYu' }] },
    }))
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('offers no quick selection until a book has been manually chosen', async () => {
    const wrapper = mountModal()
    await flushPromises()
    expect(wrapper.find('[data-testid="previous-match"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('explicitly reuses the last edition with its region even when another row holds it', async () => {
    const previous = { ...primalHunter4, region: 'us' }
    const store = useLibraryImportStore()
    store.items = {
      other: { ...primalHunter, id: 'other', selectedMatch: previous },
    }
    library.mockResolvedValue([
      { id: 9, title: previous.title, asin: previous.asin, asinRegion: 'us', fileCount: 1 },
    ])
    const wrapper = mount(LibraryImportSearchModal, {
      props: { item: alchemised, lastSelected: previous },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="previous-match"]').text()).toContain('Primal Hunter 4')
    expect(wrapper.emitted('select')).toBeUndefined()
    await wrapper.get('[data-testid="reuse-match"]').trigger('click')
    expect(wrapper.emitted('select')).toEqual([[previous]])
    expect(wrapper.emitted('close')).toHaveLength(1)
    wrapper.unmount()
  })

  it('can reuse a previous match while searching and releases the import search gate on close', async () => {
    let answer: (results: SearchResult[]) => void = () => {}
    vi.mocked(apiService.advancedSearch).mockImplementation(
      () =>
        new Promise<SearchResult[]>((resolve) => {
          answer = resolve
        }),
    )
    const previous = { ...primalHunter4, region: 'us' }
    const wrapper = mount(LibraryImportSearchModal, {
      props: { item: alchemised, lastSelected: previous },
    })
    await flushPromises()
    const store = useLibraryImportStore()
    expect(store.findMatchSearching).toBe(true)
    await wrapper.get('[data-testid="reuse-match"]').trigger('click')
    const selections = wrapper.emitted('select')
    expect(selections).toEqual([[previous]])
    wrapper.unmount()
    await flushPromises()
    expect(store.findMatchSearching).toBe(false)
    answer([{ title: 'Late result' } as SearchResult])
    await flushPromises()
    expect(selections).toHaveLength(1)
  })

  it('does not reuse an unidentified result as a new duplicate book', async () => {
    const wrapper = mount(LibraryImportSearchModal, {
      props: { item: alchemised, lastSelected: { title: 'No identifiers' } as SearchResult },
    })
    await flushPromises()
    expect(wrapper.get('[data-testid="reuse-match"]').attributes('disabled')).toBeDefined()
    await wrapper
      .get('[data-testid="previous-match"] [data-testid="find-match-result"]')
      .trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows confidence for manual results against the original scan and preserves it on selection', async () => {
    vi.mocked(apiService.advancedSearch).mockResolvedValue([
      { asin: 'B00MANUAL1', title: 'Alchemised', authors: [{ name: 'SenLinYu' }], runtime: 600 },
      { asin: 'B00MANUAL2', title: 'Alchemised', authors: [{ name: 'SenLinYu' }], runtime: 500 },
    ] as SearchResult[])
    const item = { ...alchemised, detectedDurationSeconds: 36000 }
    const store = useLibraryImportStore()
    store.items = { [item.id]: item }
    const wrapper = mountModal(item)
    await flushPromises()
    const results = wrapper.findAll('[data-testid="find-match-result"]')
    expect(results).toHaveLength(2)
    expect(results[0]!.get('[data-testid="find-match-confidence"]').text()).toContain('100%')
    expect(results[1]!.get('[data-testid="find-match-confidence"]').text()).toContain('30%')
    await results[1]!.trigger('click')
    await wrapper.get('[data-testid="find-match-confirm"]').trigger('click')
    const chosen = wrapper.emitted('select')![0]![0] as SearchResult
    store.selectMatch(item.id, chosen)
    expect(store.items[item.id]?.matchAssessment?.decision).toBe('manual')
    expect(store.items[item.id]?.matchAssessment?.confidence).toBeCloseTo(0.3)
  })

  it('hydrates a manual result before assigning confidence and keeps missing evidence low', async () => {
    vi.mocked(apiService.advancedSearch).mockResolvedValue([
      { asin: 'B00MANUAL1', title: 'Alchemised', authors: [] },
    ] as SearchResult[])
    metadata.mockResolvedValue({
      metadata: {
        asin: 'B00MANUAL1',
        title: 'Alchemised',
        runtimeMinutes: 600,
        authors: [{ name: 'SenLinYu' }],
      },
    })
    const wrapper = mountModal({ ...alchemised, detectedDurationSeconds: 36000 })
    await flushPromises()
    expect(
      wrapper.get('[data-testid="find-match-result"] [data-testid="find-match-confidence"]').text(),
    ).toContain('100%')
    expect(metadata).toHaveBeenCalledWith('B00MANUAL1', 'fr')
    wrapper.unmount()
    const unknown = mountModal(alchemised)
    await flushPromises()
    expect(
      unknown.get('[data-testid="find-match-result"] [data-testid="find-match-confidence"]').text(),
    ).toContain('37%')
  })

  it('does not turn an edited manual query into new identity evidence', async () => {
    vi.mocked(apiService.advancedSearch).mockResolvedValue([
      { asin: 'B00MANUAL1', title: 'Another Book', authors: [{ name: 'SenLinYu' }], runtime: 600 },
    ] as SearchResult[])
    const wrapper = mountModal({ ...alchemised, detectedDurationSeconds: 36000 })
    await flushPromises()
    expect(
      wrapper.get('[data-testid="find-match-result"] [data-testid="find-match-confidence"]').text(),
    ).toContain('0%')
    await wrapper.get('[data-testid="match-title"]').setValue('Another Book')
    await wrapper.get('[data-testid="match-search"]').trigger('click')
    await flushPromises()
    expect(
      wrapper.get('[data-testid="find-match-result"] [data-testid="find-match-confidence"]').text(),
    ).toContain('0%')
  })

  it('keeps the scanned ASIN at full confidence when the catalogue title differs', async () => {
    metadata.mockResolvedValue({
      metadata: {
        asin: 'B00MANUAL1',
        title: 'A Different Catalogue Title',
        runtimeMinutes: 10,
        authors: [{ name: 'Another Author' }],
      },
    })
    const wrapper = mountModal({
      ...alchemised,
      detectedAsin: 'B00MANUAL1',
      detectedDurationSeconds: 36000,
    })
    await flushPromises()
    const badge = wrapper.get(
      '[data-testid="find-match-result"] [data-testid="find-match-confidence"]',
    )
    expect(badge.text()).toContain('100%')
    expect(badge.attributes('title')).toContain('Matches the trusted ASIN')
  })

  it('does not publish late metadata confidence after canceling a manual search', async () => {
    vi.mocked(apiService.advancedSearch).mockResolvedValue([
      { asin: 'B00MANUAL1', title: 'Alchemised', authors: [] },
    ] as SearchResult[])
    let finish!: (value: unknown) => void
    metadata.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const wrapper = mountModal({ ...alchemised, detectedDurationSeconds: 36000 })
    await flushPromises()
    expect(wrapper.find('[data-testid="match-search-pending"]').exists()).toBe(true)
    await wrapper.get('[data-testid="match-cancel-search"]').trigger('click')
    finish({
      metadata: {
        asin: 'B00MANUAL1',
        title: 'Alchemised',
        runtimeMinutes: 600,
        authors: [{ name: 'SenLinYu' }],
      },
    })
    await flushPromises()
    expect(wrapper.find('[data-testid="find-match-result"]').exists()).toBe(false)
    expect(useLibraryImportStore().findMatchSearching).toBe(false)
  })

  it('updates manual confidence after rescanning while preserving the explicit choice', async () => {
    const item = { ...alchemised, detectedDurationSeconds: 36000 }
    const store = useLibraryImportStore()
    store.rootFolderId = 1
    store.items = { [item.id]: item }
    store.selectMatch(item.id, {
      asin: 'B00MANUAL1',
      title: 'Alchemised',
      runtime: 500,
      authors: [{ name: 'SenLinYu' }],
    } as SearchResult)
    expect(store.items[item.id]?.matchAssessment?.confidence).toBeCloseTo(0.3)
    const savedResults = vi.fn().mockResolvedValue({
      items: [
        {
          fullPath: item.id,
          bookFolder: item.folderPath,
          relativePath: item.relativePath,
          format: 'M4B',
          fileCount: 1,
          size: 1,
          title: 'Alchemised',
          author: 'SenLinYu',
          durationSeconds: 30000,
        },
      ],
    })
    Object.assign(apiService, { getSavedUnmatchedFiles: savedResults })
    await store.initFromRootFolder(1)
    expect(store.items[item.id]?.selectedMatch?.asin).toBe('B00MANUAL1')
    expect(store.items[item.id]?.selected).toBe(true)
    expect(store.items[item.id]?.matchAssessment?.confidence).toBeCloseTo(1)
  })

  describe('a record goes on one book', () => {
    const held = { id: 9, title: 'The other book', asin: 'B000APXZHK', asinRegion: 'fr' }
    const result = (wrapper: ReturnType<typeof mountModal>) =>
      wrapper.get('[data-testid="find-match-result"]')
    // The region the results are tagged with is the search's, France here
    async function openOn(libraryBooks: unknown[]) {
      library.mockResolvedValue(libraryBooks)
      const wrapper = mountModal()
      await flushPromises()
      return wrapper
    }

    it("greys a record a book with files holds: it can't be used", async () => {
      const wrapper = await openOn([{ ...held, fileCount: 3 }])

      expect(result(wrapper).get('[data-testid="find-match-in-use"]').text()).toBe('In use')
      expect(result(wrapper).attributes('title')).toBe(
        'In use: this record is already on "The other book"',
      )
      await result(wrapper).trigger('click')
      await flushPromises()
      expect(wrapper.get('[data-testid="find-match-confirm"]').attributes('disabled')).toBeDefined()
    })

    it("keeps a wanted book's record pickable: this import is how it gets its files", async () => {
      const wrapper = await openOn([{ ...held, fileCount: 0 }])

      expect(result(wrapper).classes()).not.toContain('unpickable')
      await result(wrapper).trigger('click')
      await flushPromises()
      expect(
        wrapper.get('[data-testid="find-match-confirm"]').attributes('disabled'),
      ).toBeUndefined()
    })

    it('keeps the same ASIN in another region pickable', async () => {
      const wrapper = await openOn([{ ...held, fileCount: 3, asinRegion: 'us' }])
      expect(result(wrapper).classes()).not.toContain('unpickable')
    })

    it('counts a region not known as the same one', async () => {
      const wrapper = await openOn([{ ...held, fileCount: 3, asinRegion: null }])
      expect(result(wrapper).classes()).toContain('unpickable')
    })

    it('greys a record another folder is matched to', async () => {
      const store = useLibraryImportStore()
      store.items = {
        other: {
          id: 'other',
          folderName: 'Other folder',
          selectedMatch: { asin: 'B000APXZHK', region: 'fr' },
        },
      } as unknown as typeof store.items
      const wrapper = await openOn([])
      expect(result(wrapper).attributes('title')).toBe(
        'In use: this record is already on "Other folder"',
      )
    })

    it("keeps the folder's own match pickable", async () => {
      library.mockResolvedValue([{ ...held, fileCount: 3 }])
      const wrapper = mountModal({
        ...alchemised,
        selectedMatch: { asin: 'B000APXZHK', region: 'fr' },
      } as unknown as typeof alchemised)
      await flushPromises()
      expect(result(wrapper).classes()).not.toContain('unpickable')
    })

    it("still opens when the library can't be read", async () => {
      library.mockRejectedValue(new Error('down'))
      const wrapper = mountModal()
      await flushPromises()
      expect(result(wrapper).classes()).not.toContain('unpickable')
    })
  })

  it('keeps the room of the results from the start, the list at its full height', async () => {
    vi.mocked(apiService.advancedSearch).mockReturnValue(new Promise(() => {}))
    const wrapper = mountModal(primalHunter)
    await flushPromises()

    // Searching as it opens, over the empty list kept at its place
    expect(field(wrapper, 'match-results-header').text()).toBe('No search request done')
    expect(field(wrapper, 'match-results-placeholder').exists()).toBe(true)
    expect(field(wrapper, 'match-results-pending').exists()).toBe(true)
  })

  it('shows the book in the same card as Repair: ASIN, Title, Author, Region, without a checkbox', async () => {
    const wrapper = mountModal()
    await flushPromises()

    expect(wrapper.findAll('.match-field-label').map((l) => l.text())).toEqual([
      'ASIN',
      'Title',
      'Author',
      'Region',
    ])
    expect((field(wrapper, 'match-title').element as HTMLInputElement).value).toBe('Alchemised')
    expect((field(wrapper, 'match-author').element as HTMLInputElement).value).toBe('SenLinYu')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="find-match-info-asin"]').text()).toContain(
      'A filled ASIN is searched on its own',
    )
    // No match yet: what the files say, without ASIN or region
    expect(field(wrapper, 'match-summary').text()).toBe('Alchemised - SenLinYu')
  })

  it('searches as it opens and shows the results under the book, with their narrator', async () => {
    vi.mocked(apiService.advancedSearch).mockResolvedValue([
      {
        asin: 'B000APXZHK',
        title: 'Alchemised',
        imageUrl: '/api/v1/images/B000APXZHK',
        authors: [{ name: 'SenLinYu' }],
        narrator: 'John Smith',
      } as unknown as SearchResult,
    ])
    const wrapper = mountModal()
    await flushPromises()

    expect(wrapper.findAll('[data-testid="find-match-result"]')).toHaveLength(1)
    expect(wrapper.find('.result-narrator').text()).toContain('John Smith')
  })

  it('routes result thumbnails through the protected image helper', async () => {
    const wrapper = mountModal()
    await flushPromises()

    expect(getProtectedImageSrc).toHaveBeenCalledWith(
      '/api/v1/images/B000APXZHK',
      '/placeholder.svg',
    )
    expect(wrapper.find('img').attributes('src')).toBe('https://example.com/protected.jpg')
  })

  it('searches the configured region first, then the region the user picks, which the match keeps', async () => {
    const search = vi.mocked(apiService.advancedSearch)
    const wrapper = mountModal(primalHunter)
    await flushPromises()
    // The region's whole catalogue: no language filter (Audible France also sells English books)
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'fr' }))
    expect(search.mock.lastCall![0]).not.toHaveProperty('language')
    expect((field(wrapper, 'match-region').element as HTMLSelectElement).value).toBe('fr')

    // A new region searches there by itself: no ASIN, so the title and author, as Search would
    search.mockResolvedValue([primalHunter4])
    metadata.mockResolvedValue({ metadata: { ...primalHunter4, runtimeMinutes: 600 } })
    await field(wrapper, 'match-region').setValue('us')
    await flushPromises()
    expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ region: 'us' }))
    expect(search.mock.lastCall![0]).not.toHaveProperty('language')

    await wrapper.get('[data-testid="find-match-result"]').trigger('click')
    expect(field(wrapper, 'match-picked').text()).toContain('Primal Hunter 4')
    expect(wrapper.emitted('select')).toBeUndefined()

    await field(wrapper, 'find-match-confirm').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('select')?.[0]?.[0]).toEqual(
      expect.objectContaining({ asin: 'B0BK9W82PQ', region: 'us' }),
    )
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('locks the region while a search runs, until it ends or is canceled', async () => {
    const search = vi.mocked(apiService.advancedSearch)
    search.mockImplementation(() => new Promise<SearchResult[]>(() => {}))
    const wrapper = mountModal(primalHunter)
    await flushPromises()
    expect(field(wrapper, 'match-search-pending').text()).toContain('France')
    expect(field(wrapper, 'match-region').attributes('disabled')).toBeDefined()

    await field(wrapper, 'match-cancel-search').trigger('click')
    expect(field(wrapper, 'match-region').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="match-search-pending"]').exists()).toBe(false)
  })

  it('offers no match until a record is picked or found for a typed ASIN', async () => {
    const wrapper = mountModal()
    await flushPromises()
    expect(field(wrapper, 'find-match-confirm').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="find-match-card"]').attributes('data-match-state')).toBe(
      'ignored',
    )
    expect(wrapper.get('[data-testid="match-legend"]').exists()).toBe(true)

    await field(wrapper, 'match-asin').setValue('B0BK9')
    await field(wrapper, 'match-search').trigger('click')
    expect(field(wrapper, 'match-results-reason').text()).toContain('Not an ASIN')
    expect(field(wrapper, 'find-match-confirm').attributes('disabled')).toBeDefined()

    await field(wrapper, 'match-asin').setValue('B000APXZHK')
    await field(wrapper, 'match-search').trigger('click')
    await flushPromises()
    await wrapper.get('[data-testid="find-match-result"]').trigger('click')
    expect(wrapper.get('[data-testid="find-match-card"]').attributes('data-match-state')).toBe(
      'matched',
    )
    expect(field(wrapper, 'find-match-confirm').attributes('disabled')).toBeUndefined()
  })

  it("opens with the scan's ASIN in the ASIN field, its title and author ready", async () => {
    // Sold in the US only: France has no record for it
    metadata.mockImplementation(async (asin: string, region: string) => {
      if (region !== 'us') return notFound()
      return { metadata: { ...primalHunter4, asin } }
    })
    const wrapper = mountModal({ ...primalHunter, detectedAsin: 'B0BK9W82PQ' })
    await flushPromises()

    expect((field(wrapper, 'match-asin').element as HTMLInputElement).value).toBe('B0BK9W82PQ')
    expect((field(wrapper, 'match-title').element as HTMLInputElement).value).toBe(
      'The Primal Hunter 4',
    )
    expect((field(wrapper, 'match-author').element as HTMLInputElement).value).toBe('Zogarth')
    // Searched as an ASIN, in the configured region
    expect(metadata).toHaveBeenLastCalledWith('B0BK9W82PQ', 'fr')
    expect(field(wrapper, 'match-results-reason').text()).toContain(
      'No record for B0BK9W82PQ in Audible France (FR)',
    )

    // The US sells it
    await field(wrapper, 'match-region').setValue('us')
    await flushPromises()
    expect(metadata).toHaveBeenLastCalledWith('B0BK9W82PQ', 'us')
    expect(wrapper.findAll('[data-testid="find-match-result"]')).toHaveLength(1)
  })

  it('keeps a scanned value that is not an ASIN in the title, as before', async () => {
    const wrapper = mountModal({ ...primalHunter, detectedAsin: '1A2B3C4D5E' })
    await flushPromises()

    expect((field(wrapper, 'match-asin').element as HTMLInputElement).value).toBe('')
    expect((field(wrapper, 'match-title').element as HTMLInputElement).value).toBe('1A2B3C4D5E')
  })

  // A record from a source other than Audible (OpenLibrary), without an ASIN
  const openLibraryBook = {
    id: '/works/OL8090838W',
    title: 'An OpenLibrary Book',
    authors: [{ name: 'Someone' }],
    metadataSource: 'OpenLibrary',
  } as unknown as SearchResult

  it('picks and uses a record without an ASIN, as Library Import can add a book from it', async () => {
    vi.mocked(apiService.advancedSearch).mockResolvedValue([openLibraryBook])
    const wrapper = mountModal()
    await flushPromises()

    const result = wrapper.get('[data-testid="find-match-result"]')
    expect(result.classes()).not.toContain('unpickable')
    await result.trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-testid="find-match-card"]').attributes('data-match-state')).toBe(
      'matched',
    )
    expect(field(wrapper, 'find-match-confirm').attributes('disabled')).toBeUndefined()
    await field(wrapper, 'find-match-confirm').trigger('click')
    expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({ id: '/works/OL8090838W' })
  })

  it("doesn't use again the record without an ASIN the folder already has", async () => {
    vi.mocked(apiService.advancedSearch).mockResolvedValue([openLibraryBook])
    const wrapper = mountModal({ ...alchemised, selectedMatch: openLibraryBook } as never)
    await flushPromises()

    await wrapper.get('[data-testid="find-match-result"]').trigger('click')
    await flushPromises()
    expect(field(wrapper, 'find-match-confirm').attributes('disabled')).toBeDefined()
  })

  it('looks a typed ASIN up in its region before it can be used', async () => {
    const wrapper = mountModal(primalHunter)
    await flushPromises()

    metadata.mockImplementation(notFound)
    await field(wrapper, 'match-asin').setValue('B0BK9W82PQ')
    await field(wrapper, 'match-asin').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(metadata).toHaveBeenLastCalledWith('B0BK9W82PQ', 'fr')
    expect(field(wrapper, 'match-results-reason').text()).toContain(
      'No record for B0BK9W82PQ in Audible France (FR)',
    )
    expect(field(wrapper, 'find-match-confirm').attributes('disabled')).toBeDefined()

    metadata.mockResolvedValue({ metadata: primalHunter4 })
    // Enter looks the ASIN up again
    await field(wrapper, 'match-asin').trigger('keydown', { key: 'Enter' })
    await flushPromises()
    await wrapper.get('[data-testid="find-match-result"]').trigger('click')
    await field(wrapper, 'find-match-confirm').trigger('click')
    expect(wrapper.emitted('select')?.[0]?.[0]).toEqual(
      expect.objectContaining({ asin: 'B0BK9W82PQ', region: 'fr' }),
    )
  })

  it("opens with the same search from the folder's scan, whatever match it already has", async () => {
    const unmatched = mountModal(primalHunter)
    await flushPromises()
    const unmatchedSearch = vi.mocked(apiService.advancedSearch).mock.calls[0]
    unmatched.unmount()
    vi.mocked(apiService.advancedSearch).mockClear()

    // Matched before, to a record in another region
    const matched = mountModal({
      ...primalHunter,
      selectedMatch: {
        ...primalHunter4,
        region: 'de',
      } as unknown as typeof alchemised.selectedMatch,
    })
    await flushPromises()

    expect(vi.mocked(apiService.advancedSearch).mock.calls[0]).toEqual(unmatchedSearch)
    expect(unmatchedSearch?.[0]).toEqual(
      expect.objectContaining({ title: 'The Primal Hunter 4', author: 'Zogarth', region: 'fr' }),
    )
    expect(metadata).not.toHaveBeenCalled()
    // The match's ASIN and region aren't the search's: the scan's values, the configured region
    expect((field(matched, 'match-asin').element as HTMLInputElement).value).toBe('')
    expect((field(matched, 'match-region').element as HTMLSelectElement).value).toBe('fr')
    // It stays the folder's current record
    expect(field(matched, 'match-current').text()).toContain('B0BK9W82PQ')
  })

  it('looks a typed ASIN up when the region changes: a record found is offered, none is an error', async () => {
    const wrapper = mountModal({
      ...primalHunter,
      selectedMatch: {
        ...primalHunter4,
        region: 'fr',
      } as unknown as typeof alchemised.selectedMatch,
    })
    await flushPromises()
    await field(wrapper, 'match-asin').setValue('B0BK9W82PQ')

    metadata.mockImplementation(notFound)
    await field(wrapper, 'match-region').setValue('de')
    await flushPromises()
    expect(field(wrapper, 'match-results-reason').text()).toContain(
      'No record for B0BK9W82PQ in Audible Germany (DE)',
    )
    expect(field(wrapper, 'find-match-confirm').attributes('disabled')).toBeDefined()

    metadata.mockResolvedValue({ metadata: { ...primalHunter4, title: 'Primal Hunter 4 (US)' } })
    await field(wrapper, 'match-region').setValue('us')
    await flushPromises()
    expect(wrapper.get('[data-testid="find-match-result"]').classes()).not.toContain('selected')
    await wrapper.get('[data-testid="find-match-result"]').trigger('click')
    expect(field(wrapper, 'match-picked').text()).toContain('Primal Hunter 4 (US)')
    // The fields stay as typed
    expect((field(wrapper, 'match-title').element as HTMLInputElement).value).toBe(
      'The Primal Hunter 4',
    )
    expect(wrapper.get('[data-testid="find-match-result"]').classes()).toContain('selected')

    await field(wrapper, 'find-match-confirm').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('select')?.[0]?.[0]).toEqual(
      expect.objectContaining({ asin: 'B0BK9W82PQ', region: 'us' }),
    )
  })

  it('closes quietly while a search is running: the cancelled request is not reported', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      // Like fetch: the request fails once its signal is aborted (the API wraps it as Network error)
      vi.mocked(apiService.advancedSearch).mockImplementation(
        (_params, signal) =>
          new Promise<SearchResult[]>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('Network error')))
          }),
      )
      const wrapper = mountModal(primalHunter)
      await flushPromises()
      expect(wrapper.find('[data-testid="match-search-pending"]').exists()).toBe(true)

      wrapper.unmount()
      await flushPromises()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('tells the import a search is running until it ends, also when the modal closes during it', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    let answer: (results: SearchResult[]) => void = () => {}
    vi.mocked(apiService.advancedSearch).mockImplementation(
      (_params, signal) =>
        new Promise<SearchResult[]>((resolve, reject) => {
          answer = resolve
          signal?.addEventListener('abort', () => reject(new Error('Network error')))
        }),
    )
    const store = useLibraryImportStore()

    const first = mountModal(primalHunter)
    await flushPromises()
    expect(store.findMatchSearching).toBe(true)
    answer([])
    await flushPromises()
    expect(store.findMatchSearching).toBe(false)
    first.unmount()

    const second = mountModal(primalHunter)
    await flushPromises()
    expect(store.findMatchSearching).toBe(true)
    second.unmount()
    await flushPromises()
    expect(store.findMatchSearching).toBe(false)
  })
})
