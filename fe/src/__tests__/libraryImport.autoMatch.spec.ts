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

const advancedSearch = vi.fn()
const getAudibleMetadata = vi.fn()
const getApplicationSettings = vi.fn()

vi.mock('@/services/api', () => ({
  apiService: {
    advancedSearch,
    getAudibleMetadata,
    getApplicationSettings,
    getSavedUnmatchedFiles: vi.fn(),
  },
}))

vi.mock('@/services/signalr', () => ({
  signalRService: { onUnmatchedScanComplete: vi.fn(() => () => {}) },
}))

vi.mock('@/utils/logger', () => ({ logger: { debug: vi.fn() } }))

// A scanned row as an `Author/Series/NN - Title` folder with correct embedded tags gives it
function scannedBook(folder: string, title: string, author: string) {
  const fullPath = `/audiobooks/${author}/${folder}/01.mp3`
  return {
    id: fullPath,
    fullPath,
    sourceFiles: [fullPath],
    folderPath: `/audiobooks/${author}/${folder}`,
    relativePath: `${author}/${folder}`,
    folderName: folder,
    detectedTitle: title,
    detectedAuthor: author,
    format: 'MP3',
    fileCount: 1,
    selectedMatch: null,
    hasSearched: false,
    isSearching: false,
    selected: false,
  }
}

function result(asin: string, title: string, author?: string): SearchResult {
  return {
    asin,
    title,
    // Title search results often carry authors without names (only the full record has them)
    authors: author ? [{ name: author }] : [{ asin: 'B000AUTHOR' }],
  } as SearchResult
}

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

  it('leaves a book unmatched when no candidate shares its title or author', async () => {
    const row = await matchOne(
      scannedBook('03 - A Storm of Swords', 'A Storm of Swords', 'George R.R. Martin'),
      [result('B00TEST001', 'American Film', 'American Film Institute')],
    )

    expect(row.selectedMatch).toBeNull()
    expect(row.selected).toBe(false)
  })

  it('leaves a book unmatched when the only candidate has an unrelated title and no author name', async () => {
    const row = await matchOne(
      scannedBook('01 - The Hunger Games', 'The Hunger Games', 'Suzanne Collins'),
      [result('B00TEST002', 'Fiction 100')],
    )

    expect(row.selectedMatch).toBeNull()
    expect(row.selected).toBe(false)
  })

  it('does not fall back to the first candidate when none is by the detected author', async () => {
    const row = await matchOne(
      scannedBook('02 - Looking Good Dead', 'Looking Good Dead', 'Peter James'),
      [
        result('B00TEST003', 'Adventures of Huckleberry Finn', 'Mark Twain'),
        result('B00TEST004', 'Tom Sawyer', 'Mark Twain'),
      ],
    )

    expect(row.selectedMatch).toBeNull()
  })

  it('rejects a candidate that only shares one word of the title', async () => {
    const row = await matchOne(
      scannedBook('14 - The Overlook', 'The Overlook', 'Michael Connelly'),
      [result('B00TEST005', 'Title I overlook', 'Some Educator')],
    )

    expect(row.selectedMatch).toBeNull()
  })

  it('prefers the candidate with the detected title over another book by the same author', async () => {
    const row = await matchOne(scannedBook('01 - Slow Horses', 'Slow Horses', 'Mick Herron'), [
      result('B00TEST006', 'Slough House', 'Mick Herron'),
      result('B00TEST007', 'Slow Horses', 'Mick Herron'),
    ])

    expect(row.selectedMatch?.asin).toBe('B00TEST007')
  })

  it('does not take another book of the same series by the same author', async () => {
    const row = await matchOne(scannedBook('01 - Slow Horses', 'Slow Horses', 'Mick Herron'), [
      result('B00TEST006', 'Slough House', 'Mick Herron'),
    ])

    expect(row.selectedMatch).toBeNull()
  })

  // Guards for the fix: a close title is still matched automatically
  it('still matches a candidate whose title adds a series suffix to the detected one', async () => {
    const row = await matchOne(scannedBook('01 - Slow Horses', 'Slow Horses', 'Mick Herron'), [
      result('B00TEST007', 'Slow Horses: Slough House, Book 1', 'Mick Herron'),
    ])

    expect(row.selectedMatch?.asin).toBe('B00TEST007')
    expect(row.selected).toBe(true)
  })

  it('still matches the same title when the author is written differently', async () => {
    const row = await matchOne(
      scannedBook('03 - A Storm of Swords', 'A Storm of Swords', 'George R.R. Martin'),
      [result('B00TEST008', 'A Storm of Swords', 'George R. R. Martin')],
    )

    expect(row.selectedMatch?.asin).toBe('B00TEST008')
  })

  it.each([
    ['The Hunger Games', 'the hunger games', true],
    ['The Hunger Games', 'Hunger Games', true],
    ['Hitchhiker’s Guide', "Hitchhiker's Guide", true],
    ['Les Misérables', 'Les Miserables', true],
    ['Jack & Jill', 'Jack and Jill', true],
    ['Jack and Jill', 'Jack & Jill', true],
    ['Jack&Jill', 'Jack and Jill', true],
    ['Jack & Jill', 'Jack Jill', false],
    ['&', 'And', false],
    ['&&', 'and and', false],
    ['Rock & Roll 1', 'Rock and Roll 2', false],
    ['Dune & Messiah', 'Dune and Children', false],
    ['三体', '三体', true],
    ['三体', '三体 II', false],
    ['Slow Horses', 'Slow Horses (Slough House, Book 1)', true],
    ['Slow Horses: Slough House, Book 1', 'Slow Horses', true],
    ['Slow Horses: Slough House, Book 1', 'Slow Horses: Slough House, Book 2', false],
    ['The Primal Hunter 4', 'The Primal Hunter 5', false],
    ['The Primal Hunter 4', 'The Primal Hunter 4: Primal Hunter, Book 4', true],
    ['The Primal Hunter 4', 'The Primal Hunter', false],
    ['Dune: Messiah', 'Dune: Children', false],
    ['Dune', 'Dune: Messiah', false],
    ['The Hunger Games', 'The Hunger Games Companion', false],
    ['The Hunger Games', 'Games Hunger The', false],
    ['It', 'Title I overlook', false],
    ['!!!', '???', false],
    ['', 'Some Book', false],
  ])('matches %j against %j only with title evidence (%s)', async (title, candidate, accepted) => {
    const row = await matchOne(scannedBook('unrelated folder', title, 'An Author'), [
      result('B00TEST009', candidate, 'An Author'),
    ])
    expect(row.selectedMatch?.asin ?? null).toBe(accepted ? 'B00TEST009' : null)
    expect(row.selected).toBe(accepted)
  })

  it.each([
    ['George R.R. Martin', 'George R. R. Martin', true],
    ['Sanderson, Brandon', 'Brandon Sanderson', true],
    ['Brandon Sanderson', 'Sanderson, Brandon', true],
    ['Martin, George R. R.', 'George R. R. Martin', true],
    ['Tolkien, J. R. R.', 'John Ronald Reuel Tolkien', true],
    ['Ward, J.R.', 'J. R. Ward', true],
    ['Author, S. R.', 'Stephen Ronald Author', true],
    ['García Márquez, Gabriel', 'Gabriel Garcia Marquez', true],
    ['Conan Doyle, Arthur', 'Arthur Conan Doyle', true],
    [' Sanderson , Brandon ', 'Brandon Sanderson', true],
    ['Sanderson, Brandon', 'Brian Sanderson', false],
    ['King, Stephen', 'Stephen Hawking', false],
    ['King, Stephen', 'King', false],
    ['King, Jr.', 'Jr King', false],
    ['Sanderson,', 'Sanderson', false],
    [', Brandon', 'Brandon', false],
    ['J. R. R. Tolkien', 'John Ronald Reuel Tolkien', true],
    ['Stephen King', 'Steven King', false],
    ['Stephen King', 'King', false],
    ['J', 'John', false],
    ['An Author', 'Another Author', false],
    ['An Author', undefined, false],
    ['', 'An Author', true],
  ])('compares named authors %j and %j (%s)', async (author, candidateAuthor, accepted) => {
    const row = await matchOne(scannedBook('Book', 'Book', author), [
      result('B00TEST009', 'Book', candidateAuthor),
    ])
    expect(row.selected).toBe(accepted)
  })

  it('considers all named coauthors and prefers author evidence over a nameless tie', async () => {
    const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
      result('B00TEST001', 'Book'),
      {
        ...result('B00TEST002', 'Book', 'Co Author'),
        authors: [{ name: 'Co Author' }, { name: 'An Author' }],
      },
    ])
    expect(row.selectedMatch?.asin).toBe('B00TEST002')
  })

  it.each([false, true])(
    'verifies missing author names using full metadata (wrapped=%s)',
    async (wrapped) => {
      const metadata = result('B00TEST001', 'Book', 'An Author')
      getAudibleMetadata.mockResolvedValue(wrapped ? { metadata } : metadata)
      const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
        { ...result('B00TEST001', 'Book'), region: 'uk' },
      ])
      expect(row.selectedMatch?.authors).toEqual([{ name: 'An Author' }])
      expect(row.selectedMatch?.region).toBe('uk')
      expect(getAudibleMetadata).toHaveBeenCalledExactlyOnceWith('B00TEST001', 'uk')
    },
  )

  it.each([
    result('B00TEST001', 'Book', 'Another Author'),
    result('B00TEST002', 'Book', 'An Author'),
    result('B00TEST001', 'Another Book', 'An Author'),
    result('B00TEST001', 'Book'),
    { title: 'Book', authors: [{ name: 'An Author' }] },
    {},
  ])('leaves an unverified authorless candidate unmatched: %j', async (metadata) => {
    getAudibleMetadata.mockResolvedValue({ metadata })
    const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
      result('B00TEST001', 'Book'),
    ])
    expect(getAudibleMetadata).toHaveBeenCalledTimes(1)
    expect(row.selectedMatch).toBeNull()
    expect(row.selected).toBe(false)
  })

  it('continues to a verified candidate after a metadata failure', async () => {
    getAudibleMetadata
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(result('B00TEST002', 'Book', 'An Author'))
    const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
      result('B00TEST001', 'Book'),
      result('B00TEST002', 'Book'),
    ])
    expect(row.selectedMatch?.asin).toBe('B00TEST002')
    expect(getAudibleMetadata).toHaveBeenCalledTimes(2)
  })

  it('does not fetch full metadata for unrelated titles or candidates with named authors', async () => {
    const row = await matchOne(scannedBook('Book', 'Book', 'An Author'), [
      result('B00TEST001', 'Other Book'),
      result('B00TEST002', 'Book', 'Another Author'),
      result('B00TEST003', 'Book', 'An Author'),
    ])
    expect(row.selectedMatch?.asin).toBe('B00TEST003')
    expect(getAudibleMetadata).not.toHaveBeenCalled()
  })

  it('requires all detected coauthors after hydrating an authorless result', async () => {
    getAudibleMetadata.mockResolvedValue(result('B00TEST001', 'Good Omens', 'Terry Pratchett'))
    const row = await matchOne(
      scannedBook('Good Omens', 'Good Omens', 'Terry Pratchett, Neil Gaiman'),
      [result('B00TEST001', 'Good Omens')],
    )
    expect(row.selected).toBe(false)
  })

  it('verifies surname-first authors and ampersand titles through full metadata', async () => {
    getAudibleMetadata.mockResolvedValue(result('B00TEST001', 'Jack and Jill', 'Patterson, James'))
    const row = await matchOne(scannedBook('Jack & Jill', 'Jack & Jill', 'James Patterson'), [
      result('B00TEST001', 'Jack and Jill'),
    ])
    expect(row.selectedMatch?.asin).toBe('B00TEST001')
    expect(getAudibleMetadata).toHaveBeenCalledTimes(1)
  })

  it('does not fetch more metadata after Stop Matching', async () => {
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
    finish(result('B00TEST001', 'Book', 'Another Author'))
    await vi.waitFor(() => expect(store.items[book.id]?.hasSearched).toBe(true))
    expect(getAudibleMetadata).toHaveBeenCalledTimes(1)
    expect(store.items[book.id]?.selected).toBe(false)
  })

  it('drops metadata arriving after its row was removed', async () => {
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
    store.items = {}
    finish(result('B00TEST001', 'Book', 'An Author'))
    await vi.waitFor(() => expect(store.isProcessing).toBe(false))
    expect(store.items).toEqual({})
  })

  it.each([
    'Terry Pratchett, Neil Gaiman',
    'Terry Pratchett; Neil Gaiman',
    'Terry Pratchett & Neil Gaiman',
    'Terry Pratchett and Neil Gaiman',
    ' Neil Gaiman , Terry Pratchett ',
    'Pratchett, Terry; Gaiman, Neil',
    'Pratchett, Terry & Neil Gaiman',
    'Terry Pratchett and Gaiman, Neil',
  ])('matches an exact-title collaboration with combined detected authors %j', async (author) => {
    const row = await matchOne(scannedBook('Good Omens', 'Good Omens', author), [
      {
        ...result('B00TEST009', 'Good Omens'),
        authors: [{ name: 'Terry Pratchett' }, { name: 'Neil Gaiman' }],
      },
    ])
    expect(row.selectedMatch?.asin).toBe('B00TEST009')
    expect(row.selected).toBe(true)
  })

  it.each([
    ['Terry Pratchett, Neil Gaiman', ['Terry Pratchett', 'Jane Writer']],
    ['Terry Pratchett, Neil Gaiman', ['Jane Writer', 'Other Author']],
    ['Terry Pratchett, Neil Gaiman', ['Terry Pratchett']],
    ['Pratchett, Terry', ['Pratchett', 'Terry']],
    ['Pratchett, Terry; Gaiman, Neil', ['Terry Pratchett']],
    ['Pratchett, Terry; Gaiman, Neil', ['Terry Pratchett', 'Neil Armstrong']],
    ['Pratchett, Terry, Gaiman, Neil', ['Terry Pratchett', 'Neil Gaiman']],
    ['Terry Pratchett, Neil Gaiman', ['Neil Gaiman Terry Pratchett']],
    ['Terry Pratchett, Jr.', ['Terry Pratchett']],
  ])(
    'does not treat partial or ambiguous detected authors %j as full agreement',
    async (author, names) => {
      const row = await matchOne(scannedBook('Good Omens', 'Good Omens', author), [
        { ...result('B00TEST009', 'Good Omens'), authors: names.map((name) => ({ name })) },
      ])
      expect(row.selectedMatch).toBeNull()
      expect(row.selected).toBe(false)
    },
  )

  it('keeps an exact full author name containing a comma intact', async () => {
    const row = await matchOne(scannedBook('Book', 'Book', 'Martin Luther King, Jr.'), [
      result('B00TEST009', 'Book', 'Martin Luther King, Jr.'),
    ])
    expect(row.selectedMatch?.asin).toBe('B00TEST009')
  })

  it('prefers the exact title to a series-suffixed title in either candidate order', async () => {
    const candidates = [
      result('B00TEST001', 'Slow Horses: Slough House, Book 1', 'Mick Herron'),
      result('B00TEST002', 'Slow Horses', 'Mick Herron'),
    ]
    for (const ordered of [candidates, [...candidates].reverse()]) {
      const row = await matchOne(scannedBook('Slow Horses', 'Slow Horses', 'Mick Herron'), ordered)
      expect(row.selectedMatch?.asin).toBe('B00TEST002')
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
})
