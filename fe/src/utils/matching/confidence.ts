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

export const AUTOMATIC_MATCH_MINIMUM = 0.9
export const AUTOMATIC_MATCH_LEAD = 0.05

export interface MatchPolicy {
  readonly weights: { readonly duration: number; readonly title: number; readonly author: number }
  readonly automaticMinimum: number
  readonly minimumLead: number
  readonly identityMode: 'strict' | 'advisory'
  readonly rejectNarratorMismatch: boolean
  readonly allowAutomaticSelection: boolean
}

export const DEFAULT_MATCH_POLICY: MatchPolicy = Object.freeze({
  weights: Object.freeze({ duration: 0.7, title: 0.2, author: 0.1 }),
  automaticMinimum: AUTOMATIC_MATCH_MINIMUM,
  minimumLead: AUTOMATIC_MATCH_LEAD,
  identityMode: 'strict',
  rejectNarratorMismatch: true,
  allowAutomaticSelection: true,
})

export const REPAIR_MATCH_POLICY: MatchPolicy = Object.freeze({
  ...DEFAULT_MATCH_POLICY,
  identityMode: 'advisory',
  rejectNarratorMismatch: false,
  allowAutomaticSelection: false,
})

function validatePolicy(policy: MatchPolicy) {
  const weights = Object.values(policy.weights)
  if (
    weights.some((value) => !Number.isFinite(value) || value < 0) ||
    Math.abs(weights.reduce((a, b) => a + b, 0) - 1) > 1e-9
  )
    throw new Error('Matching weights must be finite, nonnegative and sum to one')
  if (
    [policy.automaticMinimum, policy.minimumLead].some(
      (value) => !Number.isFinite(value) || value < 0 || value > 1,
    )
  )
    throw new Error('Matching thresholds must be between zero and one')
}

export interface CandidateEvidence {
  result: SearchResult
  identityMatches: boolean
  titleScore: number
  authorScore: number
  narratorMatches?: boolean
  narratorRequired?: boolean
}

export interface RankedCandidate {
  result: SearchResult
  confidence: number
  durationScore: number
  durationDifferenceSeconds?: number
  catalogueDurationSeconds?: number
  identityMatches: boolean
  canAutomaticallySelect: boolean
  trustedIdentifierMatch?: boolean
  reasons: string[]
}

export interface MatchAssessment {
  decision: 'automatic' | 'low-confidence' | 'ambiguous' | 'no-match' | 'manual'
  confidence: number
  localDurationSeconds?: number
  catalogueDurationSeconds?: number
  durationDifferenceSeconds?: number
  reasons: string[]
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

export function rankCandidates(
  candidates: CandidateEvidence[],
  measuredDurationSeconds?: number,
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
): RankedCandidate[] {
  validatePolicy(policy)
  const local = positiveDuration(measuredDurationSeconds)
  const unique = new Map<string, RankedCandidate>()
  candidates.forEach((candidate, index) => {
    if (
      [candidate.titleScore, candidate.authorScore].some(
        (value) => !Number.isFinite(value) || value < 0 || value > 1,
      )
    )
      throw new Error('Evidence scores must be finite and between zero and one')
    const catalogue = catalogueDurationSeconds(candidate.result)
    const hasDuration = local !== undefined && catalogue !== undefined
    const durationScore = hasDuration ? durationMatchScore(local, catalogue) : 0.1
    const reasons: string[] = []
    if (candidate.authorScore < 1) reasons.push('Author evidence is incomplete or differs')
    if (!candidate.identityMatches) reasons.push('Title or author differs from the reference')
    if (local === undefined) reasons.push('Complete audio duration is unavailable')
    if (catalogue === undefined) reasons.push('Catalogue duration is unavailable')
    if (candidate.narratorMatches === false) reasons.push('Narrator differs from the reference')
    const missingNarrator = candidate.narratorRequired && candidate.narratorMatches === undefined
    if (missingNarrator) reasons.push('Catalogue narrator could not be verified')
    const passesPolicy =
      (candidate.identityMatches || policy.identityMode === 'advisory') &&
      (!policy.rejectNarratorMismatch || candidate.narratorMatches !== false)
    const identityMatches = candidate.identityMatches && candidate.narratorMatches !== false
    let confidence = passesPolicy
      ? policy.weights.duration * durationScore +
        policy.weights.title * candidate.titleScore +
        policy.weights.author * candidate.authorScore
      : 0
    if (missingNarrator)
      confidence = Math.min(confidence, Math.max(0, policy.automaticMinimum - 0.01))
    confidence = Math.max(0, Math.min(1, confidence))
    const ranked: RankedCandidate = {
      result: candidate.result,
      confidence,
      durationScore,
      durationDifferenceSeconds: hasDuration ? Math.abs(local - catalogue) : undefined,
      catalogueDurationSeconds: catalogue,
      identityMatches,
      canAutomaticallySelect:
        policy.allowAutomaticSelection &&
        candidate.identityMatches &&
        candidate.narratorMatches !== false &&
        hasDuration &&
        !missingNarrator &&
        !!candidate.result.asin?.trim(),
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

export function chooseCandidate(
  ranked: RankedCandidate[],
  localDurationSeconds?: number,
  policy: MatchPolicy = DEFAULT_MATCH_POLICY,
): { match: SearchResult | null; assessment: MatchAssessment } {
  validatePolicy(policy)
  if (
    ranked.some(
      (candidate) =>
        !Number.isFinite(candidate.confidence) ||
        candidate.confidence < 0 ||
        candidate.confidence > 1,
    )
  )
    throw new Error('Candidate confidence must be finite and between zero and one')
  const best =
    ranked.find((candidate) => candidate.trustedIdentifierMatch) ??
    ranked.find((candidate) => policy.identityMode === 'advisory' || candidate.identityMatches)
  const assessment: MatchAssessment = {
    decision: 'no-match',
    confidence: best?.confidence ?? 0,
    localDurationSeconds: positiveDuration(localDurationSeconds),
    catalogueDurationSeconds: best?.catalogueDurationSeconds,
    durationDifferenceSeconds: best?.durationDifferenceSeconds,
    reasons: [...(best?.reasons ?? ['No candidate passed the title, author and narrator checks'])],
  }
  if (!best) return { match: null, assessment }
  if (!policy.allowAutomaticSelection) {
    assessment.decision = 'manual'
    assessment.reasons.push('This context requires an explicit choice')
    return { match: null, assessment }
  }
  assessment.decision = 'low-confidence'
  if (!best.canAutomaticallySelect || best.confidence + 1e-9 < policy.automaticMinimum) {
    assessment.reasons.push(
      `Automatic matching requires at least ${formatMatchConfidence(policy.automaticMinimum)} confidence`,
    )
    return { match: null, assessment }
  }
  if (best.trustedIdentifierMatch) {
    assessment.decision = 'automatic'
    return { match: best.result, assessment }
  }
  const runnerUp = ranked.find((candidate) => candidate !== best && candidate.identityMatches)
  if (runnerUp && best.confidence - runnerUp.confidence + 1e-9 < policy.minimumLead) {
    assessment.decision = 'ambiguous'
    assessment.reasons.push(
      `Competing editions are within ${policy.minimumLead * 100} confidence points`,
    )
    return { match: null, assessment }
  }
  assessment.decision = 'automatic'
  return { match: best.result, assessment }
}

export function formatMatchConfidence(value: number): string {
  if (!Number.isFinite(value)) return 'Unknown'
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
