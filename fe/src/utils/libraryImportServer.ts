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
import { apiService } from '@/services/api'
import { getApiValidationError } from '@/services/apiErrors'
import { isEmptyRecord, recordOfResponse } from '@/services/audiobookSearch'
import { regionLabel } from '@/utils/languageMapping'
import { buildSeriesFields } from '@/utils/seriesUtils'
import type { SeriesEntry } from '@/utils/seriesUtils'
import type { AudibleBookMetadata, SearchResult } from '@/types'
import {
  matchToMetadata,
  normalizeGenres,
  type LibraryImportItem,
} from '@/utils/libraryImportItems'

// Adding a matched row to the library and importing its files: the calls to the server, with no store state

// The Audible catalogue has no usable record for the match's ASIN in its region: the book must not
// be imported without it, the user picks the match (and its region) again
export class MatchRecordNotFoundError extends Error {}
export class MetadataLookupError extends Error {}

// Enrich metadata with full Audible data before adding to library.
// Search results often have authors: [{ asin, name: undefined }] — the full
// metadata fetch is the only way to get real author/narrator names.
export async function enrichMetadata(
  match: SearchResult,
  configuredRegion: () => Promise<string>,
): Promise<AudibleBookMetadata> {
  // A match saved before regions were recorded has none: use (and keep) the configured region
  const region = match.region || (await configuredRegion())
  const base = { ...matchToMetadata(match), region }
  if (!match.asin) return base
  const notFound = new MatchRecordNotFoundError(
    `Audible ${regionLabel(region)} has no record for ${match.asin}. ` +
      'Use "Search for a match" to pick the book again, in the right region.',
  )
  type AudiblePayload = {
    asin?: string
    title?: string
    authors?: { name?: string }[]
    narrators?: { name?: string }[]
    series?: SeriesEntry[]
  }
  let resp: { source?: string; metadata?: AudiblePayload } | AudiblePayload
  try {
    resp = await apiService.getAudibleMetadata<
      { source?: string; metadata?: AudiblePayload } | AudiblePayload
    >(match.asin, region)
  } catch (e: unknown) {
    if ((e as { status?: number })?.status === 404) throw notFound
    throw new MetadataLookupError('Audible metadata lookup failed', { cause: e })
  }
  const raw = recordOfResponse<AudiblePayload>(resp)
  if (isEmptyRecord(raw)) throw notFound
  const enrichedAuthors = (raw.authors ?? []).map((a) => a?.name ?? '').filter(Boolean)
  const enrichedNarrators = (raw.narrators ?? []).map((n) => n?.name ?? '').filter(Boolean)
  // The product record is the better source of series data than the search match, and
  // its memberships and legacy scalars have to move together.
  const enrichedSeries = buildSeriesFields(raw.series)
  return {
    ...base,
    ...(enrichedAuthors.length > 0 ? { authors: enrichedAuthors } : {}),
    ...(enrichedNarrators.length > 0 ? { narrators: enrichedNarrators } : {}),
    ...(enrichedSeries.seriesMemberships ? enrichedSeries : {}),
  }
}

export interface ImportContext {
  rootFolderPath: string
  qualityProfileId?: number
  monitored: boolean
  action: 'move' | 'hardlink/copy' | 'none'
  configuredRegion: () => Promise<string>
}

// Adds the row's match to the library (or finds it there already), then imports the row's files; returns the
// warnings the server gave. Throws when the book or any file could not be imported
export async function importItemToLibrary(
  item: LibraryImportItem,
  ctx: ImportContext,
): Promise<string[]> {
  const match = item.selectedMatch!
  const importAction = ctx.action
  let audiobookId: number
  let expectedBasePath: string | undefined
  try {
    const metadata = await enrichMetadata(match, ctx.configuredRegion)
    const sanitizedMatch = {
      ...match,
      genres: normalizeGenres(match.genres),
      series: Array.isArray(match.series)
        ? ((match.series as Array<{ name?: string }>)[0]?.name ?? undefined)
        : match.series,
    }
    const { audiobook } = await apiService.addToLibrary(metadata, {
      monitored: ctx.monitored,
      qualityProfileId: ctx.qualityProfileId,
      ...(importAction === 'none'
        ? { destinationPath: item.folderPath }
        : { destinationRoot: ctx.rootFolderPath }),
      searchResult: sanitizedMatch,
    })
    audiobookId = audiobook.id
    expectedBasePath = audiobook.basePath
  } catch (e: unknown) {
    // 409 = book already in library, extract existing audiobook from response body
    const err = e as { status?: number; body?: unknown }
    const profileError = getApiValidationError(e, 'qualityProfileId')
    if (profileError) throw new Error(profileError.message)
    if (err?.status === 409 && err?.body) {
      const body = typeof err.body === 'string' ? JSON.parse(err.body) : err.body
      if (body?.audiobook?.id) {
        audiobookId = body.audiobook.id
        // Keep authoritative placement, or let the server prepare an empty book
        // under its filesystem and audiobook locks. Never swallow a failed relocation.
        if (importAction !== 'none' && ctx.rootFolderPath) {
          expectedBasePath = (
            await apiService.prepareLibraryImportDestination(audiobookId, ctx.rootFolderPath)
          ).target
        }
      } else {
        throw e
      }
    } else {
      throw e
    }
  }
  if (importAction !== 'none' && !expectedBasePath?.trim()) {
    throw new Error('The server did not confirm the audiobook library folder.')
  }
  const importResult = await apiService.startManualImport({
    path: item.folderPath,
    mode: 'interactive',
    action: importAction,
    includeCompanionFiles: importAction !== 'none',
    cleanupEmptySourceFolders: importAction === 'move',
    items: item.sourceFiles.map((fullPath) => ({
      fullPath,
      matchedAudiobookId: audiobookId,
      ...(importAction !== 'none' ? { expectedBasePath } : {}),
    })),
  })
  const failedResult = importResult.results?.find((result) => !result.success)
  if (failedResult || importResult.importedCount !== item.sourceFiles.length) {
    const reason = failedResult?.error ?? failedResult?.skipReason
    throw new Error(
      reason ??
        `Only ${importResult.importedCount} of ${item.sourceFiles.length} file(s) were imported`,
    )
  }

  const warnings: string[] = []
  for (const result of importResult.results ?? []) {
    if (result.success && result.warning) warnings.push(result.warning)
  }
  return warnings
}
