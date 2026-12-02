import type { SearchResult } from '@/types'
import { detectedAuthorsMatch, matchTitle, pickBestMatch } from './identity'
import {
  DEFAULT_MATCH_POLICY,
  rankCandidates,
  type MatchPolicy,
  type RankedCandidate,
} from './confidence'

/** Evidence supplied by a screen, independent of its store, route or editable search fields. */
export interface MatchReference {
  title?: string
  authors?: readonly string[]
  narrators?: readonly string[]
  durationSeconds?: number
  /** Supply only independently trusted identifiers, such as an ASIN read from file tags. */
  trustedAsin?: string
  durationLabel?: string
}

export function rankBookCandidates(
  results: SearchResult[],
  reference: MatchReference,
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
): RankedCandidate[] {
  const authors = reference.authors?.filter((name) => name.trim()) ?? []
  const narrators = reference.narrators?.filter((name) => name.trim()) ?? []
  const title = reference.title ?? ''
  const ranked = rankCandidates(
    results.map((result) => {
      const actualAuthors =
        result.authors
          ?.map((author) => author.name?.trim())
          .filter((name): name is string => !!name) ?? []
      const actualNarrators =
        result.narrators
          ?.map((narrator) => narrator.name?.trim())
          .filter((name): name is string => !!name) ?? []
      if (!actualNarrators.length && result.narrator?.trim())
        actualNarrators.push(result.narrator.trim())
      const authorMatches =
        !authors.length || authors.every((name) => detectedAuthorsMatch(name, actualAuthors))
      const titleMatches = !!pickBestMatch([result], title)
      return {
        result,
        identityMatches: titleMatches && authorMatches,
        titleScore:
          matchTitle(result.title ?? '') === matchTitle(title) && !!matchTitle(title)
            ? 1
            : titleMatches
              ? 0.95
              : 0,
        authorScore: !authors.length ? 0.5 : authorMatches ? 1 : 0,
        narratorRequired: narrators.length > 0,
        narratorMatches:
          narrators.length && actualNarrators.length
            ? narrators.every((name) => detectedAuthorsMatch(name, actualNarrators))
            : undefined,
      }
    }),
    reference.durationSeconds,
    policy,
  )
  for (const assessment of ranked) {
    if (
      reference.trustedAsin?.trim() &&
      reference.trustedAsin.trim().toUpperCase() === assessment.result.asin?.trim().toUpperCase()
    ) {
      assessment.confidence = 1
      assessment.identityMatches = true
      assessment.canAutomaticallySelect = policy.allowAutomaticSelection
      assessment.trustedIdentifierMatch = true
      assessment.reasons = ['Matches the trusted ASIN']
    } else if (policy.identityMode === 'advisory') {
      assessment.reasons.push('Existing metadata is advisory and may be the match being corrected')
    }
  }
  return ranked.sort((a, b) => b.confidence - a.confidence)
}

export function assessBookCandidate(
  reference: MatchReference,
  result: SearchResult,
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
): RankedCandidate {
  return rankBookCandidates([result], reference, policy)[0]!
}
