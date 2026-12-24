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
// Start Matching's automatic pick (issue #1237): a search result is only taken as the match when its
// title and detected author agree with verified metadata. The search answers a
// pool of loose candidates; when none of them is the book, the row must stay unmatched for the user
// to pick, instead of taking the first candidate.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { SearchResult } from '@/types'
import { server } from './support/libraryImportScanHarness'

// What the server says the folder's saved results are
const savedResultsAre = (answer: unknown) => server.queryAnswers.set('folderResults', () => answer)

const advancedSearch = vi.fn()
const getAudibleMetadata = vi.fn()
const getApplicationSettings = vi.fn()

vi.mock('@/services/api', () => ({
  apiService: {
    advancedSearch,
    getAudibleMetadata,
    getApplicationSettings,
  },
}))

vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)

vi.mock('@/utils/logger', () => ({ logger: { debug: vi.fn() } }))
import { result, scannedBook } from './support/libraryImportAutoMatch'

async function matchOne(book: ReturnType<typeof scannedBook>, candidates: SearchResult[]) {
  const { useLibraryImportStore } = await import('@/stores/libraryImport')
  const store = useLibraryImportStore()
  advancedSearch.mockResolvedValue(candidates)
  store.items = { [book.id]: book }

  store.startProcessing()
  await vi.waitFor(() => expect(store.isProcessing).toBe(false))

  const row = store.items[book.id]!
  expect(row.hasSearched).toBe(true)
  return row
}
describe('library import automatic matching (issue #1237)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getAudibleMetadata.mockReset().mockResolvedValue({})
    localStorage.clear()
    setActivePinia(createPinia())
    getApplicationSettings.mockResolvedValue({ defaultSearchRegion: 'us' })
  })

  it('ranks the exact title first but defers equally timed distinct editions', async () => {
    const candidates = [
      result('B00TEST001', 'Slow Horses: Slough House, Book 1', 'Mick Herron'),
      result('B00TEST002', 'Slow Horses', 'Mick Herron'),
    ]
    for (const ordered of [candidates, [...candidates].reverse()]) {
      const row = await matchOne(scannedBook('Slow Horses', 'Slow Horses', 'Mick Herron'), ordered)
      expect(row.selectedMatch).toBeNull()
      expect(row.matchSuggestions?.[0]?.result.asin).toBe('B00TEST002')
      expect(row.matchAssessment?.decision).toBe('ambiguous')
    }
  })

  it('compares a tagless row with the same fallback title that was searched', async () => {
    const book = { ...scannedBook('Slow Horses', '', ''), fullPath: '/incoming/Slow Horses.m4b' }
    const row = await matchOne(book, [
      result('B00TEST001', 'Slough House'),
      result('B00TEST002', 'Slow Horses'),
    ])
    expect(advancedSearch).toHaveBeenCalledWith(expect.objectContaining({ title: 'Slow Horses' }))
    expect(row.selectedMatch?.asin).toBe('B00TEST002')
  })

  it('keeps manual matching available for a rejected automatic candidate', async () => {
    const book = scannedBook('Slow Horses', 'Slow Horses', 'Mick Herron')
    const candidate = result('B00TEST001', 'Slough House', 'Mick Herron')
    const row = await matchOne(book, [candidate])
    expect(row.selected).toBe(false)
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    store.selectMatch(book.id, candidate)
    expect(store.items[book.id]?.selected).toBe(true)
    expect(store.items[book.id]?.selectedMatch?.asin).toBe('B00TEST001')
  })

  it('chooses the duration-matching edition instead of the first work match', async () => {
    const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
      { ...result('B00TEST001', 'Book', 'An Author'), runtime: 500 },
      result('B00TEST002', 'Book', 'An Author'),
    ])
    expect(row.selectedMatch?.asin).toBe('B00TEST002')
    expect(row.matchAssessment?.confidence).toBeCloseTo(1)
    expect(row.matchSuggestions?.map((suggestion) => suggestion.result.asin)).toEqual([
      'B00TEST002',
      'B00TEST001',
    ])
  })

  it('does not auto-select when the complete local duration is missing', async () => {
    const row = await matchOne(
      { ...scannedBook('Book', 'Book', 'An Author'), detectedDurationSeconds: undefined },
      [result('B00TEST001', 'Book', 'An Author')],
    )
    expect(row.selectedMatch).toBeNull()
    expect(row.matchAssessment?.decision).toBe('low-confidence')
    expect(row.matchAssessment?.confidence).toBeCloseTo(0.37)
  })

  it('hydrates a missing catalogue duration before ranking editions', async () => {
    getAudibleMetadata.mockResolvedValue({
      metadata: {
        asin: 'B00TEST001',
        title: 'Book',
        runtimeMinutes: 600,
        authors: [{ name: 'An Author' }],
      },
    })
    const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
      { ...result('B00TEST001', 'Book', 'An Author'), runtime: undefined },
    ])
    expect(row.selected).toBe(true)
    expect(row.matchAssessment?.catalogueDurationSeconds).toBe(36000)
    expect(getAudibleMetadata).toHaveBeenCalledExactlyOnceWith('B00TEST001', 'us')
  })

  it('rejects a conflicting narrator even when its runtime is perfect', async () => {
    getAudibleMetadata.mockResolvedValue({
      ...result('B00TEST001', 'Book', 'An Author'),
      narrators: [{ name: 'Simon Vance' }],
    })
    const row = await matchOne(
      { ...scannedBook('Book', 'Book', 'An Author'), detectedNarrator: 'Stephen Fry' },
      [
        { ...result('B00TEST001', 'Book', 'An Author'), narrators: [{ name: 'Simon Vance' }] },
        { ...result('B00TEST002', 'Book', 'An Author'), narrators: [{ name: 'Stephen Fry' }] },
      ],
    )
    expect(row.selectedMatch?.asin).toBe('B00TEST002')
    expect(
      row.matchSuggestions?.find((suggestion) => suggestion.result.asin === 'B00TEST001')
        ?.confidence,
    ).toBe(0)
  })

  it('lets the verified full runtime replace a stale search lengthMinutes value', async () => {
    getAudibleMetadata.mockResolvedValue({
      metadata: {
        asin: 'B00TEST001',
        title: 'Book',
        runtimeMinutes: 500,
        authors: [{ name: 'An Author' }],
      },
    })
    const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
      { ...result('B00TEST001', 'Book'), lengthMinutes: 600 },
    ])
    expect(row.selectedMatch).toBeNull()
    expect(row.matchAssessment?.catalogueDurationSeconds).toBe(30000)
    expect(row.matchAssessment?.confidence).toBeCloseTo(0.3)
  })

  it('uses narrators from every source track rather than only the representative file', async () => {
    const row = await matchOne(
      {
        ...scannedBook('Book', 'Book', 'An Author'),
        detectedNarrator: 'Stephen Fry',
        detectedNarrators: ['Stephen Fry', 'Jim Dale'],
      },
      [
        { ...result('B00TEST001', 'Book', 'An Author'), narrators: [{ name: 'Stephen Fry' }] },
        {
          ...result('B00TEST002', 'Book', 'An Author'),
          narrators: [{ name: 'Stephen Fry' }, { name: 'Jim Dale' }],
        },
      ],
    )
    expect(row.selectedMatch?.asin).toBe('B00TEST002')
  })

  it('hydrates joined narrator search text before checking all source credits', async () => {
    getAudibleMetadata.mockResolvedValue({
      ...result('B00TEST001', 'Book', 'An Author'),
      narrators: [{ name: 'Stephen Fry' }, { name: 'Jim Dale' }],
    })
    const row = await matchOne(
      {
        ...scannedBook('Book', 'Book', 'An Author'),
        detectedNarrators: ['Stephen Fry', 'Jim Dale'],
      },
      [{ ...result('B00TEST001', 'Book', 'An Author'), narrator: 'Stephen Fry, Jim Dale' }],
    )
    expect(row.selectedMatch?.asin).toBe('B00TEST001')
    expect(getAudibleMetadata).toHaveBeenCalledExactlyOnceWith('B00TEST001', 'us')
  })

  it('does not replace an explicit manual choice with a late automatic answer', async () => {
    let finish!: (value: SearchResult) => void
    getAudibleMetadata.mockReturnValueOnce(
      new Promise<SearchResult>((resolve) => {
        finish = resolve
      }),
    )
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    const book = scannedBook('Book', 'Book', 'An Author')
    advancedSearch.mockResolvedValue([result('B00TEST001', 'Book')])
    store.items = { [book.id]: book }
    store.startProcessing()
    await vi.waitFor(() => expect(getAudibleMetadata).toHaveBeenCalledTimes(1))
    const manual = result('B00TEST002', 'Manual choice', 'An Author')
    store.selectMatch(book.id, manual)
    finish(result('B00TEST001', 'Book', 'An Author'))
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
    expect(store.items[book.id]?.selectedMatch?.asin).toBe(manual.asin)
  })

  it('preserves a manual choice for a row still waiting in the automatic queue', async () => {
    let finish!: (value: SearchResult[]) => void
    advancedSearch.mockReturnValueOnce(
      new Promise<SearchResult[]>((resolve) => {
        finish = resolve
      }),
    )
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    const first = scannedBook('First', 'First', 'An Author')
    const second = scannedBook('Second', 'Second', 'An Author')
    store.items = { [first.id]: first, [second.id]: second }
    store.startProcessing()
    await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
    store.selectMatch(second.id, result('B00MANUAL1', 'Manual', 'An Author'))
    finish([result('B00TEST001', 'First', 'An Author')])
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
    expect(advancedSearch).toHaveBeenCalledTimes(1)
    expect(store.items[second.id]?.selectedMatch?.asin).toBe('B00MANUAL1')
  })

  it('ignores an answer after a rescan changes the tagged identifier', async () => {
    let finish!: (value: SearchResult[]) => void
    advancedSearch.mockReturnValueOnce(
      new Promise<SearchResult[]>((resolve) => {
        finish = resolve
      }),
    )
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    const book = scannedBook('Book', 'Book', 'An Author')
    store.items = { [book.id]: book }
    store.startProcessing()
    await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
    store.items[book.id] = { ...store.items[book.id]!, detectedAsin: 'B00NEWASIN' }
    finish([result('B00TEST001', 'Book', 'An Author')])
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
    expect(store.items[book.id]?.selectedMatch).toBeNull()
    expect(store.items[book.id]?.hasSearched).toBe(false)
  })

  it('does not select from a partially verified pool after Stop', async () => {
    let finish!: (value: SearchResult) => void
    getAudibleMetadata.mockReturnValueOnce(
      new Promise<SearchResult>((resolve) => {
        finish = resolve
      }),
    )
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    const book = scannedBook('Book', 'Book', 'An Author')
    advancedSearch.mockResolvedValue([result('B00TEST001', 'Book'), result('B00TEST002', 'Book')])
    store.items = { [book.id]: book }
    store.startProcessing()
    await vi.waitFor(() => expect(getAudibleMetadata).toHaveBeenCalledTimes(1))
    store.stopProcessing()
    finish(result('B00TEST001', 'Book', 'An Author'))
    await vi.waitFor(() => expect(store.items[book.id]?.hasSearched).toBe(true))
    expect(store.items[book.id]?.selectedMatch).toBeNull()
    expect(getAudibleMetadata).toHaveBeenCalledTimes(1)
  })

  it('restores confidence without storing full candidate pools, and invalidates it after changed audio', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    const book = scannedBook('Book', 'Book', 'An Author')
    store.rootFolderId = 1
    await matchOne(book, [result('B00TEST001', 'Book', 'An Author')])
    const saved = JSON.parse(localStorage.getItem('listenarr-import-matches-1')!)[book.id]
    expect(saved.matchAssessment.confidence).toBeCloseTo(1)
    expect(saved.matchSuggestions).toBeUndefined()
    const scan = {
      fullPath: book.id,
      relativePath: 'Book',
      bookFolder: book.folderPath,
      fileCount: 1,
      size: 1,
      title: 'Book',
      author: 'An Author',
      format: 'MP3',
      durationSeconds: 36000,
    }
    savedResultsAre({ items: [scan] })
    setActivePinia(createPinia())
    const restored = useLibraryImportStore()
    await restored.initFromRootFolder(1)
    expect(restored.items[book.id]?.selected).toBe(true)
    expect(restored.items[book.id]?.matchAssessment?.confidence).toBeCloseTo(1)
    savedResultsAre({
      items: [{ ...scan, durationSeconds: 18000 }],
    })
    await restored.initFromRootFolder(1)
    expect(restored.items[book.id]?.selectedMatch).toBeNull()
    expect(restored.items[book.id]?.hasSearched).toBe(false)
  })

  it('ranks again after a rescan supplies previously missing duration evidence', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    const book = { ...scannedBook('Book', 'Book', 'An Author'), detectedDurationSeconds: undefined }
    store.rootFolderId = 1
    const row = await matchOne(book, [result('B00TEST001', 'Book', 'An Author')])
    expect(row.matchAssessment?.decision).toBe('low-confidence')
    savedResultsAre({
      items: [
        {
          fullPath: book.id,
          relativePath: 'Book',
          bookFolder: book.folderPath!,
          fileCount: 1,
          size: 1,
          title: 'Book',
          author: 'An Author',
          format: 'MP3',
          durationSeconds: 36000,
        },
      ],
    })
    await store.initFromRootFolder(1)
    expect(store.items[book.id]?.hasSearched).toBe(false)
    expect(store.items[book.id]?.matchAssessment).toBeUndefined()
    store.startProcessing()
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
    expect(store.items[book.id]?.selectedMatch?.asin).toBe('B00TEST001')
  })

  it('invalidates a saved automatic choice when a one-second rescan change crosses the threshold', async () => {
    const { useLibraryImportStore } = await import('@/stores/libraryImport')
    const store = useLibraryImportStore()
    const book = scannedBook('Book', 'Book', 'An Author')
    store.rootFolderId = 1
    const candidate = { ...result('B00TEST001', 'Book', 'An Author'), runtime: 36145 / 60 }
    const row = await matchOne(book, [candidate])
    expect(row.selected).toBe(true)
    savedResultsAre({
      items: [
        {
          fullPath: book.id,
          relativePath: 'Book',
          bookFolder: book.folderPath!,
          fileCount: 1,
          size: 1,
          title: 'Book',
          author: 'An Author',
          format: 'MP3',
          durationSeconds: 35999,
        },
      ],
    })
    await store.initFromRootFolder(1)
    expect(store.items[book.id]?.hasSearched).toBe(false)
    store.startProcessing()
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
    expect(store.items[book.id]?.selectedMatch).toBeNull()
    expect(store.items[book.id]?.matchAssessment?.confidence).toBeLessThan(0.9)
  })
})
