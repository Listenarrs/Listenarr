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
// A book entered by hand, for editions no metadata catalogue knows. It has no ASIN: the backend
// accepts that, and a typed ASIN couldn't be verified.
import type { AudibleBookMetadata, SearchResult } from '@/types'

export const MANUAL_METADATA_SOURCE = 'manual'

/** The form's fields, as typed */
export interface ManualBookValue {
  title: string
  subtitle: string
  authors: string
  narrators: string
  series: string
  seriesNumber: string
  publishYear: string
  language: string
  description: string
  imageUrl: string
}

export type ManualBookErrors = Partial<Record<keyof ManualBookValue, string>>

/** A valid book: trimmed, names split, empty optional fields left out */
export interface ManualBook {
  title: string
  authors: string[]
  subtitle?: string
  narrators?: string[]
  series?: string
  seriesNumber?: string
  publishYear?: string
  language?: string
  description?: string
  imageUrl?: string
}

export function manualBookValue(initial: Partial<ManualBookValue> = {}): ManualBookValue {
  return {
    title: '',
    subtitle: '',
    authors: '',
    narrators: '',
    series: '',
    seriesNumber: '',
    publishYear: '',
    language: '',
    description: '',
    imageUrl: '',
    // An undefined entry must not override the default ''
    ...Object.fromEntries(Object.entries(initial).filter(([, v]) => v != null)),
  }
}

// Names are separated by commas or new lines, as in the add dialog's metadata editor
export function splitNames(value: string): string[] {
  return value
    .split(/[\r\n,]+/)
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function validateManualBook(value: ManualBookValue): ManualBookErrors {
  const errors: ManualBookErrors = {}
  if (!value.title.trim()) errors.title = 'A title is required.'
  if (splitNames(value.authors).length === 0) errors.authors = 'At least one author is required.'
  if (value.seriesNumber.trim() && !value.series.trim()) {
    errors.seriesNumber = 'A series number needs a series name.'
  }
  const year = value.publishYear.trim()
  if (year && !/^\d{4}$/.test(year)) errors.publishYear = 'A year has four digits, e.g. 2024.'
  // Only http(s): the server downloads the cover through its image cache
  const imageUrl = value.imageUrl.trim()
  if (imageUrl && !isHttpUrl(imageUrl)) {
    errors.imageUrl = 'A cover URL starts with http:// or https://.'
  }
  return errors
}

function optional<K extends string>(key: K, value: string): Partial<Record<K, string>> {
  const trimmed = value.trim()
  return trimmed ? ({ [key]: trimmed } as Record<K, string>) : {}
}

export function normalizeManualBook(value: ManualBookValue): ManualBook {
  const narrators = splitNames(value.narrators)
  return {
    title: value.title.trim(),
    authors: splitNames(value.authors),
    ...optional('subtitle', value.subtitle),
    ...(narrators.length > 0 ? { narrators } : {}),
    ...optional('series', value.series),
    ...optional('seriesNumber', value.seriesNumber),
    ...optional('publishYear', value.publishYear),
    ...optional('language', value.language),
    ...optional('description', value.description),
    ...optional('imageUrl', value.imageUrl),
  }
}

// Unique per book: the backend keys a cover without ASIN or ISBN on the search result's id
// (Library Import sends the match, Add New sends it through the metadata's searchResult)
function newManualId(): string {
  // getRandomValues, not randomUUID: that one is missing on plain-HTTP origins
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `manual-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

/** A Library Import match: read by matchToMetadata, imported without an Audible lookup */
export function manualBookToSearchResult(
  book: ManualBook,
  id: string = newManualId(),
): SearchResult {
  return {
    id,
    title: book.title,
    artist: book.authors.join(', '),
    album: book.series ?? '',
    category: '',
    source: MANUAL_METADATA_SOURCE,
    publishedDate: book.publishYear ?? '',
    format: '',
    size: 0,
    magnetLink: '',
    torrentUrl: '',
    nzbUrl: '',
    downloadType: '',
    asin: '',
    metadataSource: MANUAL_METADATA_SOURCE,
    authors: book.authors.map((name) => ({ name })),
    ...(book.narrators ? { narrators: book.narrators.map((name) => ({ name })) } : {}),
    ...(book.subtitle ? { subtitle: book.subtitle } : {}),
    ...(book.series ? { series: book.series } : {}),
    ...(book.seriesNumber ? { seriesNumber: book.seriesNumber } : {}),
    // matchToMetadata takes the publish year from the first four characters of releaseDate
    ...(book.publishYear ? { releaseDate: book.publishYear } : {}),
    ...(book.language ? { language: book.language } : {}),
    ...(book.description ? { description: book.description } : {}),
    ...(book.imageUrl ? { imageUrl: book.imageUrl } : {}),
  }
}

/** Add New: the metadata AddLibraryModal adds */
export function manualBookToMetadata(book: ManualBook): AudibleBookMetadata {
  const { title, authors, ...rest } = book
  return {
    title,
    authors,
    asin: '',
    source: MANUAL_METADATA_SOURCE,
    metadataSource: MANUAL_METADATA_SOURCE,
    searchResult: manualBookToSearchResult(book),
    ...rest,
  }
}

const names = (list?: { name?: string }[]) =>
  (list ?? [])
    .map((a) => a.name)
    .filter(Boolean)
    .join(', ')

/** A manual match back in the form, to edit what was typed */
export function manualBookValueFromMatch(match: SearchResult): ManualBookValue {
  return manualBookValue({
    title: match.title,
    subtitle: match.subtitle,
    authors: names(match.authors),
    narrators: names(match.narrators),
    series: match.series,
    seriesNumber: match.seriesNumber,
    publishYear: match.releaseDate?.substring(0, 4),
    language: match.language,
    description: match.description,
    imageUrl: match.imageUrl,
  })
}

export function isManualMatch(match: SearchResult | null | undefined): match is SearchResult {
  return match?.metadataSource === MANUAL_METADATA_SOURCE
}
