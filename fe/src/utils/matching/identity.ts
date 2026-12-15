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
import type { SearchResult } from '@/types'

function normalizeMatchText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function matchTitle(value: string): string {
  if (!normalizeMatchText(value)) return ''
  return normalizeMatchText(value.replace(/&/g, ' and ')).replace(/^(?:a|an|the) /, '')
}

// Only discard an explicit catalogue series suffix, not arbitrary subtitles (which can name a
// different book). Keep numbers in the comparison so Book 1 cannot become Book 2.
function titleWithoutSeries(value: string): string {
  return value.replace(/\s*[:(]\s*[^:()]+,\s*(?:book|volume|vol\.?)\s+\d+(?:\.\d+)?\s*\)?\s*$/i, '')
}

function authorNameWords(value: string): string[] {
  const parts = value.split(',').map((part) => part.trim())
  if (parts.some((part) => !normalizeMatchText(part))) return []
  // A single comma can mark a surname-first name. Require a one-word side to avoid
  // interpreting two full coauthor names as one inverted name; leave suffixes in place.
  if (
    parts.length === 2 &&
    !/[;&]|\band\b/i.test(value) &&
    !/^(?:jr\.?|sr\.?|ii|iii|iv|v|ph\.?d\.?|m\.?d\.?)$/i.test(parts[1]!) &&
    parts.some((part) => normalizeMatchText(part).split(' ').length === 1)
  ) {
    return normalizeMatchText(`${parts[1]} ${parts[0]}`).split(' ')
  }
  return normalizeMatchText(value).split(' ')
}

function authorsMatch(expected: string, actual: string): boolean {
  const left = authorNameWords(expected)
  const right = authorNameWords(actual)
  if (!left.length || !right.length) return false
  if (left.join(' ') === right.join(' ')) return true
  return (
    left.length > 1 &&
    left.length === right.length &&
    left[left.length - 1] === right[right.length - 1] &&
    left.every((word, index) => {
      const other = right[index]!
      return word === other || ((word.length === 1 || other.length === 1) && word[0] === other[0])
    })
  )
}

// Shared with the row's warning so a verified name variant is not shown as a conflict.
export function detectedAuthorsMatch(expected: string, actual: string[]): boolean {
  // Keep full-name comparisons first: a comma can belong to one name (e.g. a suffix).
  if (actual.some((author) => authorsMatch(expected, author))) return true
  const explicitNames = expected.split(/\s*[;&]\s*|\s+and\s+/i)
  const names = (explicitNames.length > 1 ? explicitNames : expected.split(',')).map((name) =>
    name.trim(),
  )
  // Strong separators preserve commas inside surname-first names. Only infer full names;
  // every detected coauthor must agree, not just one name shared with a different work.
  return (
    names.length > 1 &&
    names.every(
      (name) =>
        authorNameWords(name).length > 1 && actual.some((author) => authorsMatch(name, author)),
    )
  )
}

// Search returns a loose candidate pool. Automatic selection needs positive title evidence;
// a detected author needs verified names too. Uncertain rows remain available for manual matching.
export function pickBestMatch(
  results: SearchResult[],
  title: string,
  detectedAuthor?: string,
): SearchResult | null {
  const needle = matchTitle(title)
  if (!needle) return null
  const bareTitle = matchTitle(titleWithoutSeries(title))
  if (!bareTitle) return null
  const seriesNumber = (text: string) =>
    /,\s*(?:book|volume|vol\.?)\s+(\d+(?:\.\d+)?)\s*\)?\s*$/i.exec(text)?.[1]
  let best: SearchResult | null = null
  let bestScore = 0
  for (const result of results) {
    const candidate = result.title ?? ''
    const candidateTitle = matchTitle(candidate)
    const exact = candidateTitle === needle
    if (!exact && matchTitle(titleWithoutSeries(candidate)) !== bareTitle) continue
    if (
      seriesNumber(title) &&
      seriesNumber(candidate) &&
      seriesNumber(title) !== seriesNumber(candidate)
    )
      continue
    const authors =
      result.authors
        ?.map((author) => author.name?.trim())
        .filter((name): name is string => !!name) ?? []
    const hasAuthor = !!detectedAuthor?.trim() && authors.length > 0
    if (detectedAuthor?.trim() && !detectedAuthorsMatch(detectedAuthor, authors)) continue
    const score = (exact ? 4 : 2) + (hasAuthor ? 1 : 0)
    if (score > bestScore) {
      best = result
      bestScore = score
    }
  }
  return best
}
