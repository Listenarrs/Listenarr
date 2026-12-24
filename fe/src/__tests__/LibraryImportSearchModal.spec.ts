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
import { server } from './support/libraryImportScanHarness'
import type { SearchResult } from '@/types'
import { useLibraryImportStore, type LibraryImportItem } from '@/stores/libraryImport'
import LibraryImportSearchModal from '@/components/domain/audiobook/LibraryImportSearchModal.vue'

const getProtectedImageSrc = vi.fn(() => 'https://example.com/protected.jpg')

vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock('@/composables/useProtectedImages', () => ({
  useProtectedImages: () => ({
    getProtectedImageSrc,
  }),
}))
import { alchemised } from './support/libraryImportSearchModalFixtures'

function mountModal(item: LibraryImportItem = alchemised) {
  return mount(LibraryImportSearchModal, { props: { item } })
}

const metadata = vi.fn()
const library = vi.fn()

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
    server.queryAnswers.set('folderResults', () => ({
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
    }))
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
})
