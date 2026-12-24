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
import type { SearchResult, AudibleBookMetadata, UnmatchedFileItem } from '@/types'
import type { MatchAssessment, RankedCandidate } from '@/utils/matching/confidence'
import { assessBookCandidate } from '@/utils/matching/bookMatching'
import { libraryImportReference } from '@/utils/matching/references'
import { buildSeriesFields } from '@/utils/seriesUtils'
import type { SeriesEntry } from '@/utils/seriesUtils'

// The rows of Library Import and how they are made from what the server found and what the user chose:
// pure functions, no state (the store holds the state)

export interface ImportMatchAssessment extends MatchAssessment {
  scanTitle?: string
  scanAuthor?: string
  scanNarrator?: string
  scanNarrators?: string[]
  scanAsin?: string
}

export interface LibraryImportItem {
  id: string // = fullPath (unique key)
  fullPath: string // path to audio file
  sourceFiles: string[] // all source files represented by this row
  folderPath: string // bookFolder (parent directory)
  relativePath: string // relative to root folder
  folderName: string // search term: last non-empty path segment
  // Detected from file scan
  detectedTitle?: string
  detectedAuthor?: string
  detectedAsin?: string
  detectedSeries?: string
  detectedNarrator?: string
  detectedNarrators?: string[]
  detectedDurationSeconds?: number
  matchAssessment?: ImportMatchAssessment
  matchSuggestions?: RankedCandidate[]
  format: string
  fileCount: number
  // Match state
  selectedMatch: SearchResult | null
  hasSearched: boolean // true once auto-search was attempted
  isSearching: boolean // currently in-flight
  // Why the last import dropped the match (its Audible record could not be found)
  matchError?: string
  // Selection
  selected: boolean
}

function extractFolderName(relativePath: string): string {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean)
  // Prefer the last meaningful segment (author/title structure)
  return parts[parts.length - 1] ?? relativePath
}

export function normalizeGenres(genres: unknown): string[] | undefined {
  if (!Array.isArray(genres)) return genres as string[] | undefined
  return genres
    .map((g) => (typeof g === 'string' ? g : ((g as { name?: string })?.name ?? '')))
    .filter(Boolean)
}

export function unmatchedToImportItem(item: UnmatchedFileItem): LibraryImportItem {
  return {
    id: item.fullPath,
    fullPath: item.fullPath,
    sourceFiles:
      item.sourceFiles && item.sourceFiles.length > 0 ? item.sourceFiles : [item.fullPath],
    folderPath: item.bookFolder,
    relativePath: item.relativePath,
    folderName: extractFolderName(item.relativePath),
    detectedTitle: item.title,
    detectedAuthor: item.author,
    detectedAsin: item.asin,
    detectedSeries: item.series,
    detectedNarrator: item.narrator,
    detectedNarrators: item.narrators,
    detectedDurationSeconds: item.durationSeconds ?? undefined,
    format: item.format,
    fileCount: item.fileCount,
    selectedMatch: null,
    hasSearched: false,
    isSearching: false,
    selected: false,
  }
}

export function matchToMetadata(result: SearchResult): AudibleBookMetadata {
  const authors: string[] =
    result.authors && result.authors.length > 0
      ? result.authors.map((a) => a.name ?? '').filter(Boolean)
      : []

  // series may come back as AudibleSeries[] from the search endpoint. A book can belong to
  // more than one series (Audnexus seriesPrimary/seriesSecondary), so every entry becomes a
  // membership; the scalar fields stay populated from the primary for older consumers.
  const seriesRaw = result.series as unknown
  const seriesEntries = Array.isArray(seriesRaw) ? (seriesRaw as SeriesEntry[]) : []
  const seriesFields = buildSeriesFields(seriesEntries)
  const series = seriesFields.series ?? (typeof seriesRaw === 'string' ? seriesRaw : undefined)
  const seriesNumber = seriesFields.seriesNumber ?? result.seriesNumber
  const seriesAsin = seriesFields.seriesAsin ?? result.seriesAsin

  return {
    title: result.title ?? '',
    asin: result.asin ?? '',
    authors,
    subtitle: result.subtitle,
    series,
    seriesNumber,
    seriesAsin,
    ...(seriesFields.seriesMemberships
      ? { seriesMemberships: seriesFields.seriesMemberships }
      : {}),
    description: result.description,
    publisher: result.publisher,
    language: result.language,
    runtime: result.runtime ?? result.lengthMinutes,
    imageUrl: result.imageUrl,
    // SearchResult.genres comes as objects {asin, name, type} from Audible;
    // AudibleBookMetadata.genres expects string[] (genre names only)
    genres: normalizeGenres(result.genres),
    narrators: result.narrators?.map((n) => n.name ?? '').filter(Boolean),
    publishYear: result.releaseDate?.substring(0, 4) ?? result.publishDate?.substring(0, 4),
    metadataSource: result.metadataSource,
    region: result.region,
  }
}

type ImportSelectionState = Pick<
  LibraryImportItem,
  | 'selectedMatch'
  | 'hasSearched'
  | 'selected'
  | 'matchError'
  | 'matchAssessment'
  | 'matchSuggestions'
>

export function manualMatchAssessment(
  item: LibraryImportItem,
  result: SearchResult,
): ImportMatchAssessment {
  const assessment = assessBookCandidate(libraryImportReference(item), result)
  return {
    decision: 'manual',
    confidence: assessment.confidence,
    localDurationSeconds: item.detectedDurationSeconds,
    catalogueDurationSeconds: assessment.catalogueDurationSeconds,
    durationDifferenceSeconds: assessment.durationDifferenceSeconds,
    reasons: assessment.reasons,
  }
}

export function sameNarratorSnapshot(left: string[] = [], right: string[] = []): boolean {
  return left.length === right.length && left.every((name, index) => name === right[index])
}

export function restoreImportItem(
  scan: UnmatchedFileItem,
  existing?: ImportSelectionState,
): LibraryImportItem {
  const fresh = unmatchedToImportItem(scan)
  if (!existing) return fresh
  const assessment = existing.matchAssessment
  // Confidence belongs to the scanned input snapshot. Changed audio/tags must be ranked again;
  // an explicit manual choice and legacy saved matches retain their existing behavior.
  if (
    assessment &&
    assessment.decision !== 'manual' &&
    ((!fresh.detectedAsin && assessment.localDurationSeconds !== fresh.detectedDurationSeconds) ||
      assessment.scanTitle !== fresh.detectedTitle ||
      assessment.scanAuthor !== fresh.detectedAuthor ||
      assessment.scanNarrator !== fresh.detectedNarrator ||
      !sameNarratorSnapshot(assessment.scanNarrators, fresh.detectedNarrators) ||
      assessment.scanAsin !== fresh.detectedAsin)
  )
    return fresh
  return {
    ...fresh,
    selectedMatch: existing.selectedMatch,
    hasSearched: existing.hasSearched,
    selected: existing.selected,
    matchError: existing.matchError,
    matchAssessment:
      assessment?.decision === 'manual' && existing.selectedMatch
        ? manualMatchAssessment(fresh, existing.selectedMatch)
        : assessment,
    matchSuggestions: existing.matchSuggestions,
  }
}
