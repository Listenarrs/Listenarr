import type { SearchResult } from '@/types'

export const AUTOMATIC_MATCH_MINIMUM = 0.9
export const AUTOMATIC_MATCH_LEAD = 0.05

export interface ImportCandidateEvidence {
  result: SearchResult
  identityMatches: boolean
  titleScore: number
  authorScore: number
  narratorMatches?: boolean
  narratorRequired?: boolean
}

export interface RankedImportCandidate {
  result: SearchResult
  confidence: number
  durationScore: number
  durationDifferenceSeconds?: number
  catalogueDurationSeconds?: number
  identityMatches: boolean
  canAutomaticallySelect: boolean
  reasons: string[]
}

export interface ImportMatchAssessment {
  decision: 'automatic' | 'low-confidence' | 'ambiguous' | 'no-match' | 'manual'
  confidence: number
  localDurationSeconds?: number
  catalogueDurationSeconds?: number
  durationDifferenceSeconds?: number
  reasons: string[]
  scanTitle?: string
  scanAuthor?: string
  scanNarrator?: string
  scanNarrators?: string[]
  scanAsin?: string
}

export function positiveDuration(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

// SearchResult runtime and lengthMinutes are catalogue minutes; scanner duration is seconds.
export function catalogueDurationSeconds(result: SearchResult): number | undefined {
  const minutes = positiveDuration(result.lengthMinutes) ?? positiveDuration(result.runtime)
  return minutes === undefined ? undefined : positiveDuration(minutes * 60)
}

export function durationMatchScore(localSeconds: number, catalogueSeconds: number): number {
  if (
    positiveDuration(localSeconds) === undefined ||
    positiveDuration(catalogueSeconds) === undefined
  )
    return 0
  const difference = Math.abs(localSeconds - catalogueSeconds)
  const minutes = difference / 60
  // Same absolute-difference curve used by Audiobookshelf, with a relative safeguard
  // so a short clip cannot get full confidence against a substantially longer recording.
  const absolute =
    minutes <= 1 ? 1 : minutes <= 5 ? 1.1 - 0.1 * minutes : minutes <= 10 ? 1.2 - 0.12 * minutes : 0
  const relativeDifference = difference / Math.max(localSeconds, catalogueSeconds, 600)
  const relative = Math.max(0, Math.min(1, (0.2 - relativeDifference) / 0.18))
  return Math.max(0, Math.min(absolute, relative, 1))
}

export function rankImportCandidates(
  candidates: ImportCandidateEvidence[],
  measuredDurationSeconds?: number,
): RankedImportCandidate[] {
  const local = positiveDuration(measuredDurationSeconds)
  const unique = new Map<string, RankedImportCandidate>()
  candidates.forEach((candidate, index) => {
    const catalogue = catalogueDurationSeconds(candidate.result)
    const hasDuration = local !== undefined && catalogue !== undefined
    const durationScore = hasDuration ? durationMatchScore(local, catalogue) : 0.1
    const reasons: string[] = []
    if (candidate.authorScore < 1) reasons.push('No scanned author is available for comparison')
    if (!candidate.identityMatches) reasons.push('Title or author does not agree with the scan')
    if (local === undefined) reasons.push('Complete scanned audio duration is unavailable')
    if (catalogue === undefined) reasons.push('Catalogue duration is unavailable')
    if (candidate.narratorMatches === false)
      reasons.push('Narrator conflicts with the scanned narrator')
    const missingNarrator = candidate.narratorRequired && candidate.narratorMatches === undefined
    if (missingNarrator) reasons.push('Catalogue narrator could not be verified')
    const identityMatches = candidate.identityMatches && candidate.narratorMatches !== false
    let confidence = identityMatches
      ? 0.7 * durationScore + 0.2 * candidate.titleScore + 0.1 * candidate.authorScore
      : 0
    if (missingNarrator) confidence = Math.min(confidence, AUTOMATIC_MATCH_MINIMUM - 0.01)
    confidence = Math.max(0, Math.min(1, confidence))
    const ranked: RankedImportCandidate = {
      result: candidate.result,
      confidence,
      durationScore,
      durationDifferenceSeconds: hasDuration ? Math.abs(local - catalogue) : undefined,
      catalogueDurationSeconds: catalogue,
      identityMatches,
      canAutomaticallySelect:
        identityMatches && hasDuration && !missingNarrator && !!candidate.result.asin?.trim(),
      reasons,
    }
    const key = candidate.result.asin?.trim()
      ? `${candidate.result.region ?? ''}:${candidate.result.asin.trim().toUpperCase()}`
      : `unidentified:${index}`
    const existing = unique.get(key)
    if (!existing || ranked.confidence > existing.confidence) unique.set(key, ranked)
  })
  return [...unique.values()].sort(
    (a, b) =>
      b.confidence - a.confidence ||
      `${a.result.region}:${a.result.asin}`.localeCompare(`${b.result.region}:${b.result.asin}`),
  )
}

export function chooseImportCandidate(
  ranked: RankedImportCandidate[],
  localDurationSeconds?: number,
): { match: SearchResult | null; assessment: ImportMatchAssessment } {
  const best = ranked.find((candidate) => candidate.identityMatches)
  const assessment: ImportMatchAssessment = {
    decision: 'no-match',
    confidence: best?.confidence ?? 0,
    localDurationSeconds: positiveDuration(localDurationSeconds),
    catalogueDurationSeconds: best?.catalogueDurationSeconds,
    durationDifferenceSeconds: best?.durationDifferenceSeconds,
    reasons: [...(best?.reasons ?? ['No candidate passed the title, author and narrator checks'])],
  }
  if (!best) return { match: null, assessment }
  assessment.decision = 'low-confidence'
  if (!best.canAutomaticallySelect || best.confidence + 1e-9 < AUTOMATIC_MATCH_MINIMUM) {
    assessment.reasons.push('Automatic matching requires at least 90% confidence')
    return { match: null, assessment }
  }
  const runnerUp = ranked.find((candidate) => candidate !== best && candidate.identityMatches)
  if (runnerUp && best.confidence - runnerUp.confidence + 1e-9 < AUTOMATIC_MATCH_LEAD) {
    assessment.decision = 'ambiguous'
    assessment.reasons.push('Competing editions are within five confidence points')
    return { match: null, assessment }
  }
  assessment.decision = 'automatic'
  return { match: best.result, assessment }
}

export function formatMatchConfidence(value: number): string {
  return `${Math.floor((Math.max(0, Math.min(1, value)) + 1e-9) * 1000) / 10}%`
}

export function formatAudioDuration(seconds?: number): string {
  if (positiveDuration(seconds) === undefined) return 'Unknown'
  const total = Math.round(seconds!)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return `${hours > 0 ? `${hours}h ` : ''}${minutes}m ${total % 60}s`
}

export function formatDurationDifference(seconds?: number): string {
  return seconds === 0 ? '0s' : formatAudioDuration(seconds)
}
