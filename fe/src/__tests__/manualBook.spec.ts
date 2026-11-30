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
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SearchResult } from '@/types'
import {
  manualBookValue,
  isManualMatch,
  manualBookToMetadata,
  manualBookToSearchResult,
  manualBookValueFromMatch,
  MANUAL_METADATA_SOURCE,
  normalizeManualBook,
  splitNames,
  validateManualBook,
} from '@/utils/manualBook'

const season2 = manualBookValue({
  title: '  DCC Audio Immersion Tunnel Season 2 ',
  authors: 'Matt Dinniman',
  narrators: 'Johnathan McClain,  Travis Baldree\nAndrea Parsneau, ',
  series: 'Dungeon Crawler Carl Audio Immersion Tunnel',
  seriesNumber: '2',
  publishYear: '2025',
  imageUrl: 'https://example.com/cover.jpg',
})

describe('manualBookValue', () => {
  it('ignores undefined entries so they cannot override a default', () => {
    const value = manualBookValue({ title: 'T', authors: undefined })
    expect(value.title).toBe('T')
    expect(value.authors).toBe('')
  })
})

describe('splitNames', () => {
  it('splits on commas and new lines and drops blanks', () => {
    expect(splitNames(' A, B\n\nC ,')).toEqual(['A', 'B', 'C'])
  })
})

describe('validateManualBook', () => {
  it('accepts a complete book', () => {
    expect(validateManualBook(season2)).toEqual({})
  })

  it('requires a title and an author', () => {
    expect(validateManualBook(manualBookValue({ title: ' ', authors: ' , ' }))).toEqual({
      title: 'A title is required.',
      authors: 'At least one author is required.',
    })
  })

  it('rejects a series number without a series', () => {
    const errors = validateManualBook({ ...season2, series: '' })
    expect(errors.seriesNumber).toBe('A series number needs a series name.')
  })

  it('rejects a year that is not four digits', () => {
    expect(validateManualBook({ ...season2, publishYear: '25' }).publishYear).toBe(
      'A year has four digits, e.g. 2024.',
    )
  })

  it('rejects a cover URL that is not http(s)', () => {
    for (const imageUrl of ['ftp://example.com/c.jpg', 'javascript:alert(1)', 'cover.jpg']) {
      expect(validateManualBook({ ...season2, imageUrl }).imageUrl).toBe(
        'A cover URL starts with http:// or https://.',
      )
    }
  })
})

describe('normalizeManualBook', () => {
  it('trims, splits names and leaves out empty optional fields', () => {
    expect(normalizeManualBook(season2)).toEqual({
      title: 'DCC Audio Immersion Tunnel Season 2',
      authors: ['Matt Dinniman'],
      narrators: ['Johnathan McClain', 'Travis Baldree', 'Andrea Parsneau'],
      series: 'Dungeon Crawler Carl Audio Immersion Tunnel',
      seriesNumber: '2',
      publishYear: '2025',
      imageUrl: 'https://example.com/cover.jpg',
    })
  })
})

describe('manualBookToSearchResult', () => {
  it('builds a match without ASIN, marked manual', () => {
    const result = manualBookToSearchResult(normalizeManualBook(season2), 'manual-1')
    expect(result).toMatchObject({
      id: 'manual-1',
      asin: '',
      title: 'DCC Audio Immersion Tunnel Season 2',
      source: MANUAL_METADATA_SOURCE,
      metadataSource: MANUAL_METADATA_SOURCE,
      authors: [{ name: 'Matt Dinniman' }],
      narrators: [
        { name: 'Johnathan McClain' },
        { name: 'Travis Baldree' },
        { name: 'Andrea Parsneau' },
      ],
      series: 'Dungeon Crawler Carl Audio Immersion Tunnel',
      seriesNumber: '2',
      releaseDate: '2025',
      imageUrl: 'https://example.com/cover.jpg',
    })
    expect(isManualMatch(result)).toBe(true)
  })

  it('leaves out optional keys of a minimal book', () => {
    const book = normalizeManualBook(manualBookValue({ title: 'T', authors: 'A' }))
    const result = manualBookToSearchResult(book)
    for (const key of ['narrators', 'series', 'seriesNumber', 'releaseDate', 'imageUrl']) {
      expect(key in result).toBe(false)
    }
    const metadata = manualBookToMetadata(book)
    for (const key of ['narrators', 'series', 'seriesNumber', 'publishYear', 'imageUrl']) {
      expect(key in metadata).toBe(false)
    }
  })

  describe('without crypto.randomUUID', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('still gives each match its own id', () => {
      vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
      const book = normalizeManualBook(season2)
      expect(manualBookToSearchResult(book).id).not.toBe(manualBookToSearchResult(book).id)
    })
  })

  it('gives each manual match its own id', () => {
    const book = normalizeManualBook(season2)
    expect(manualBookToSearchResult(book).id).not.toBe(manualBookToSearchResult(book).id)
  })
})

describe('manualBookToMetadata', () => {
  it('builds add-to-library metadata without ASIN', () => {
    expect(manualBookToMetadata(normalizeManualBook(season2))).toEqual({
      searchResult: expect.objectContaining({ id: expect.stringMatching(/^manual-/) }),
      title: 'DCC Audio Immersion Tunnel Season 2',
      authors: ['Matt Dinniman'],
      asin: '',
      source: MANUAL_METADATA_SOURCE,
      metadataSource: MANUAL_METADATA_SOURCE,
      narrators: ['Johnathan McClain', 'Travis Baldree', 'Andrea Parsneau'],
      series: 'Dungeon Crawler Carl Audio Immersion Tunnel',
      seriesNumber: '2',
      publishYear: '2025',
      imageUrl: 'https://example.com/cover.jpg',
    })
  })
})

describe('manualBookToMetadata cover key', () => {
  it('gives each book its own search result id', () => {
    const book = normalizeManualBook(season2)
    expect(manualBookToMetadata(book).searchResult?.id).not.toBe(
      manualBookToMetadata(book).searchResult?.id,
    )
  })
})

describe('manualBookValueFromMatch', () => {
  it('gives back what was typed', () => {
    const book = normalizeManualBook(season2)
    const full = { ...book, subtitle: 'Part two', language: 'english', description: 'A story' }
    expect(normalizeManualBook(manualBookValueFromMatch(manualBookToSearchResult(full)))).toEqual(
      full,
    )
    expect(
      normalizeManualBook(manualBookValueFromMatch(manualBookToSearchResult(book, 'manual-1'))),
    ).toEqual(book)
  })
})

describe('isManualMatch', () => {
  it('is false for catalogue matches and no match', () => {
    expect(isManualMatch(null)).toBe(false)
    expect(isManualMatch(undefined)).toBe(false)
    expect(isManualMatch({ metadataSource: 'audible' } as SearchResult)).toBe(false)
  })
})
