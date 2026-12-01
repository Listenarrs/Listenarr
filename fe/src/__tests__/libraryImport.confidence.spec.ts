import { describe, expect, it } from 'vitest'
import type { SearchResult } from '@/types'
import {
  catalogueDurationSeconds,
  chooseImportCandidate,
  durationMatchScore,
  rankImportCandidates,
  type ImportCandidateEvidence,
} from '@/utils/libraryImportConfidence'

function candidate(
  asin: string,
  minutes: number | undefined = 600,
  extra: Partial<ImportCandidateEvidence> = {},
): ImportCandidateEvidence {
  return {
    result: { asin, region: 'us', title: 'Book', runtime: minutes } as SearchResult,
    identityMatches: true,
    titleScore: 1,
    authorScore: 1,
    ...extra,
  }
}

describe('Library Import edition confidence', () => {
  it.each([
    [0, 1],
    [60, 1],
    [120, 0.9],
    [300, 0.6],
    [600, 0],
    [3600, 0],
  ])('scores a %s second difference as %s for a full book', (difference, score) => {
    expect(durationMatchScore(36000, 36000 + difference)).toBeCloseTo(score)
  })

  it('converts catalogue minutes exactly once and respects the explicit minutes field', () => {
    expect(catalogueDurationSeconds({ runtime: 600 } as SearchResult)).toBe(36000)
    expect(catalogueDurationSeconds({ runtime: 36000, lengthMinutes: 600 } as SearchResult)).toBe(
      36000,
    )
    const ranked = rankImportCandidates([candidate('B000000001')], 36000)
    expect(ranked[0]?.durationDifferenceSeconds).toBe(0)
    expect(ranked[0]?.confidence).toBeCloseTo(1)
  })

  it.each([0, -1, NaN, Infinity, undefined])(
    'keeps unavailable local duration %s low-confidence',
    (duration) => {
      const ranked = rankImportCandidates([candidate('B000000001')], duration)
      const outcome = chooseImportCandidate(ranked, duration)
      expect(outcome.match).toBeNull()
      expect(outcome.assessment.decision).toBe('low-confidence')
      expect(outcome.assessment.confidence).toBeCloseTo(0.37)
    },
  )

  it.each([0, -1, NaN, Infinity, Number.MAX_VALUE])(
    'does not accept invalid catalogue duration %s',
    (runtime) => {
      const ranked = rankImportCandidates([candidate('B000000001', runtime)], 36000)
      expect(chooseImportCandidate(ranked, 36000).match).toBeNull()
    },
  )

  it('prefers a clearly closer edition over provider order in either direction', () => {
    const candidates = [candidate('B000000001', 590), candidate('B000000002', 600)]
    for (const ordered of [candidates, [...candidates].reverse()]) {
      const outcome = chooseImportCandidate(rankImportCandidates(ordered, 36000), 36000)
      expect(outcome.match?.asin).toBe('B000000002')
      expect(outcome.assessment.confidence).toBeCloseTo(1)
    }
  })

  it('does not let title presentation outweigh stronger edition evidence', () => {
    const ranked = rankImportCandidates(
      [candidate('B000000001', 602), candidate('B000000002', 600, { titleScore: 0.95 })],
      36000,
    )
    expect(chooseImportCandidate(ranked, 36000).match?.asin).toBe('B000000002')
  })

  it('leaves similarly timed editions for manual selection regardless of provider order', () => {
    const candidates = [candidate('B000000001', 600), candidate('B000000002', 600.5)]
    for (const ordered of [candidates, [...candidates].reverse()]) {
      const outcome = chooseImportCandidate(rankImportCandidates(ordered, 36000), 36000)
      expect(outcome.match).toBeNull()
      expect(outcome.assessment.decision).toBe('ambiguous')
    }
  })

  it('deduplicates one ASIN before assessing competing editions', () => {
    const ranked = rankImportCandidates([candidate('B000000001'), candidate('b000000001')], 36000)
    expect(ranked).toHaveLength(1)
    expect(chooseImportCandidate(ranked, 36000).match?.asin).toBe('B000000001')
  })

  it.each([{ identityMatches: false }, { narratorMatches: false }, { narratorRequired: true }])(
    'does not override missing or conflicting identity evidence: %j',
    (extra) => {
      const ranked = rankImportCandidates([candidate('B000000001', 600, extra)], 36000)
      expect(chooseImportCandidate(ranked, 36000).match).toBeNull()
    },
  )

  it('does not award full duration confidence to a tiny partial clip', () => {
    expect(
      chooseImportCandidate(rankImportCandidates([candidate('B000000001', 1)], 2), 2).match,
    ).toBeNull()
  })

  it('requires a catalogue identifier for automatic selection', () => {
    expect(
      chooseImportCandidate(rankImportCandidates([candidate('')], 36000), 36000).match,
    ).toBeNull()
  })

  it.each([
    [145, true],
    [146, false],
  ])('applies the unrounded automatic threshold at %s seconds', (difference, accepted) => {
    const outcome = chooseImportCandidate(
      rankImportCandidates([candidate('B000000001', 600 + difference / 60)], 36000),
      36000,
    )
    expect(outcome.match !== null).toBe(accepted)
  })
})
