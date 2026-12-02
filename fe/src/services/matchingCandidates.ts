import { apiService } from '@/services/api'
import {
  metadataToSearchResult,
  recordOfResponse,
  type AudibleMetadataResponse,
} from '@/services/audiobookSearch'
import type { SearchResult } from '@/types'
import {
  catalogueDurationSeconds,
  DEFAULT_MATCH_POLICY,
  type MatchPolicy,
} from '@/utils/matching/confidence'
import { rankBookCandidates, type MatchReference } from '@/utils/matching/bookMatching'
import { detectedAuthorsMatch, pickBestMatch } from '@/utils/matching/identity'

export interface CandidatePreparationOptions {
  region: string
  policy?: MatchPolicy
  signal?: AbortSignal
  isActive?: () => boolean
  keepUnverified?: boolean
}

/** Hydrate evidence without selecting a record or mutating a screen/store. */
export async function prepareCandidates(
  results: SearchResult[],
  reference: MatchReference,
  options: CandidatePreparationOptions,
) {
  const verified: SearchResult[] = []
  const policy = options.policy ?? DEFAULT_MATCH_POLICY
  const isActive = () => !options.signal?.aborted && (options.isActive?.() ?? true)
  const authors = reference.authors?.filter((name) => name.trim()) ?? []
  const narrators = reference.narrators?.filter((name) => name.trim()) ?? []
  let incomplete = false
  for (const candidate of results) {
    const actualAuthors =
      candidate.authors
        ?.map((author) => author.name?.trim())
        .filter((name): name is string => !!name) ?? []
    if (
      policy.identityMode === 'strict' &&
      (!pickBestMatch([candidate], reference.title ?? '') ||
        (authors.length &&
          actualAuthors.length &&
          !authors.every((name) => detectedAuthorsMatch(name, actualAuthors))))
    ) {
      verified.push(candidate)
      continue
    }
    const needsAuthors = authors.length > 0 && !actualAuthors.length
    const needsNarrators =
      narrators.length > 0 &&
      !narrators.every((name) =>
        detectedAuthorsMatch(name, candidate.narrators?.map((n) => n.name ?? '') ?? []),
      )
    if (!needsAuthors && !needsNarrators && catalogueDurationSeconds(candidate) !== undefined) {
      verified.push(candidate)
      continue
    }
    if (!candidate.asin || !isActive()) {
      verified.push(candidate)
      if (!isActive()) incomplete = true
      continue
    }
    try {
      const response = await apiService.getAudibleMetadata<AudibleMetadataResponse>(
        candidate.asin,
        candidate.region || options.region,
      )
      const metadata = recordOfResponse<Partial<SearchResult>>(response)
      if (metadata.asin?.toUpperCase() !== candidate.asin.toUpperCase() || !metadata.title) {
        if (options.keepUnverified) verified.push(candidate)
        continue
      }
      const full = metadataToSearchResult(response, candidate.asin)
      const fullDuration = catalogueDurationSeconds(full)
      verified.push({
        ...candidate,
        title: full.title,
        authors: full.authors?.some((author) => author.name?.trim())
          ? full.authors
          : candidate.authors,
        narrators: full.narrators ?? candidate.narrators,
        narrator: full.narrator ?? candidate.narrator,
        runtime: fullDuration === undefined ? candidate.runtime : fullDuration / 60,
        lengthMinutes: fullDuration === undefined ? candidate.lengthMinutes : undefined,
        language: full.language ?? candidate.language,
        subtitle: full.subtitle ?? candidate.subtitle,
      })
    } catch {
      verified.push(candidate)
    }
  }
  return { results: verified, incomplete }
}

export async function prepareSearchMatches(
  results: SearchResult[],
  reference: MatchReference,
  options: CandidatePreparationOptions,
): Promise<SearchResult[]> {
  options.signal?.throwIfAborted()
  const prepared = await prepareCandidates(results, reference, { ...options, keepUnverified: true })
  options.signal?.throwIfAborted()
  return rankBookCandidates(prepared.results, reference, options.policy).map(
    (candidate) => candidate.result,
  )
}
