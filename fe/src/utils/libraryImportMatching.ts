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
import { prepareCandidates } from '@/services/matchingCandidates'
import {
  catalogueDurationSeconds,
  chooseCandidate,
  type RankedCandidate,
} from '@/utils/matching/confidence'
import { rankBookCandidates } from '@/utils/matching/bookMatching'
import { libraryImportReference } from '@/utils/matching/references'
import type { SearchResult } from '@/types'
import {
  sameNarratorSnapshot,
  type ImportMatchAssessment,
  type LibraryImportItem,
} from '@/utils/libraryImportItems'

// What the automatic matching decides for a row from the search results, verified against the catalogue

export async function verifiedAutomaticMatch(
  results: SearchResult[],
  title: string,
  item: LibraryImportItem,
  region: string,
  isCurrentRun: () => boolean,
) {
  const reference = libraryImportReference(item, title)
  const prepared = await prepareCandidates(results, reference, {
    region,
    isActive: isCurrentRun,
  })
  const suggestions = rankBookCandidates(prepared.results, reference)
  const outcome = chooseCandidate(suggestions, reference.durationSeconds)
  if (prepared.incomplete) {
    outcome.match = null
    outcome.assessment.decision = 'low-confidence'
    outcome.assessment.reasons.push('Matching stopped before all editions could be verified')
  }
  return { ...outcome, suggestions }
}

// ASIN results are authoritative: the first result is taken without comparing authors
export function directAsinOutcome(results: SearchResult[], item: LibraryImportItem) {
  return {
    match: results[0] ?? null,
    assessment: {
      decision: results.length ? 'automatic' : 'no-match',
      confidence: results.length ? 1 : 0,
      localDurationSeconds: item.detectedDurationSeconds,
      catalogueDurationSeconds: results[0] ? catalogueDurationSeconds(results[0]) : undefined,
      reasons: ['Direct ASIN lookup'],
    } as ImportMatchAssessment,
    suggestions: [] as RankedCandidate[],
  }
}

// Whether a rescan changed what the row was matched from, so the answer no longer fits it
export function scanSnapshotChanged(current: LibraryImportItem, searched: LibraryImportItem) {
  return (
    current.detectedTitle !== searched.detectedTitle ||
    current.detectedAuthor !== searched.detectedAuthor ||
    current.detectedAsin !== searched.detectedAsin ||
    current.detectedNarrator !== searched.detectedNarrator ||
    !sameNarratorSnapshot(current.detectedNarrators, searched.detectedNarrators) ||
    current.detectedDurationSeconds !== searched.detectedDurationSeconds
  )
}
