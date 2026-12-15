import { describe, expect, it, vi } from 'vitest'
import type { Audiobook, SearchResult } from '@/types'
import { assessBookCandidate, rankBookCandidates } from '@/utils/matching/bookMatching'
import { audiobookReference } from '@/utils/matching/references'
import {
  chooseCandidate,
  DEFAULT_MATCH_POLICY,
  REPAIR_MATCH_POLICY,
  rankCandidates,
} from '@/utils/matching/confidence'
import { prepareCandidates, prepareSearchMatches } from '@/services/matchingCandidates'
const mocks = vi.hoisted(() => ({ lookup: vi.fn() }))
vi.mock('@/services/api', () => ({ apiService: { getAudibleMetadata: mocks.lookup } }))
const product = (asin: string, runtime = 600, title = 'Book', author = 'An Author') =>
  ({ asin, runtime, title, authors: [{ name: author }], region: 'us' }) as SearchResult

describe('shared book matching', () => {
  it('keeps strict identity separate from advisory Repair scoring and automatic eligibility', () => {
    const reference = { title: 'Old Wrong Title', authors: ['Old Author'], durationSeconds: 36000 }
    const result = product('B00MATCH01')
    expect(assessBookCandidate(reference, result).confidence).toBe(0)
    const ranked = rankBookCandidates([result], reference, REPAIR_MATCH_POLICY)
    expect(ranked[0]?.confidence).toBeCloseTo(0.7)
    expect(ranked[0]?.identityMatches).toBe(false)
    expect(ranked[0]?.canAutomaticallySelect).toBe(false)
    expect(chooseCandidate(ranked, reference.durationSeconds, REPAIR_MATCH_POLICY).match).toBeNull()
    // A caller cannot bypass a context's manual-only policy by supplying ranks made elsewhere.
    const strict = rankBookCandidates([result], {
      title: 'Book',
      authors: ['An Author'],
      durationSeconds: 36000,
    })
    expect(chooseCandidate(strict, 36000, REPAIR_MATCH_POLICY).match).toBeNull()
  })

  it('uses recorded complete file duration instead of the possibly wrong catalogue ASIN/runtime', () => {
    const book = {
      id: 1,
      title: 'Book',
      authors: ['An Author'],
      asin: 'B00WRONG01',
      runtime: 600,
      fileCount: 2,
      files: [
        { id: 1, durationSeconds: 600 },
        { id: 2, durationSeconds: 1200 },
      ],
    } as Audiobook
    const reference = audiobookReference(book)
    expect(reference.durationSeconds).toBe(1800)
    expect(reference.trustedAsin).toBeUndefined()
    expect(
      assessBookCandidate(reference, product(book.asin!), REPAIR_MATCH_POLICY).confidence,
    ).toBeCloseTo(0.3)
    expect(
      assessBookCandidate(reference, product('B00RIGHT01', 30), REPAIR_MATCH_POLICY).confidence,
    ).toBeCloseTo(1)
  })

  it.each([undefined, 0, -1, NaN, Infinity])(
    'does not infer a complete file duration when a track is %s',
    (durationSeconds) => {
      const book = {
        id: 1,
        title: 'Book',
        runtime: 600,
        files: [
          { id: 1, durationSeconds: 100 },
          { id: 2, durationSeconds },
        ],
      } as Audiobook
      expect(audiobookReference(book).durationSeconds).toBeUndefined()
      expect(
        audiobookReference({ ...book, files: [{ id: 1, durationSeconds: 100 }], fileCount: 2 })
          .durationSeconds,
      ).toBeUndefined()
    },
  )

  it('does not infer duration for a metadata-only record or overflowed totals', () => {
    expect(
      audiobookReference({ id: 1, title: 'Book', runtime: 600 }).durationSeconds,
    ).toBeUndefined()
    expect(
      audiobookReference({
        id: 1,
        title: 'Book',
        files: [
          { id: 1, durationSeconds: Number.MAX_VALUE },
          { id: 2, durationSeconds: Number.MAX_VALUE },
        ],
      }).durationSeconds,
    ).toBeUndefined()
  })

  it('accepts an explicitly trusted file ASIN without treating an ordinary library ASIN as proof', () => {
    const reference = { title: 'Book', trustedAsin: 'b00match01' }
    expect(assessBookCandidate(reference, product('B00MATCH01', 100, 'Different')).confidence).toBe(
      1,
    )
    expect(
      assessBookCandidate(
        { title: 'Book' },
        product('B00MATCH01', 100, 'Different'),
        REPAIR_MATCH_POLICY,
      ).confidence,
    ).toBeLessThan(1)
  })

  it('supports per-call weights/thresholds without changing the default policy', () => {
    const evidence = [
      { result: product('B00MATCH01', 590), identityMatches: true, titleScore: 1, authorScore: 1 },
    ]
    const policy = {
      ...DEFAULT_MATCH_POLICY,
      weights: { duration: 0.4, title: 0.4, author: 0.2 },
      automaticMinimum: 0.5,
    }
    const ranked = rankCandidates(evidence, 36000, policy)
    expect(ranked[0]?.confidence).toBeCloseTo(0.6)
    expect(chooseCandidate(ranked, 36000, policy).match?.asin).toBe('B00MATCH01')
    expect(rankCandidates(evidence, 36000)[0]?.confidence).toBeCloseTo(0.3)
    expect(() =>
      rankCandidates(evidence, 36000, {
        ...policy,
        weights: { duration: NaN, title: 1, author: 0 },
      }),
    ).toThrow()
    expect(() => rankCandidates([{ ...evidence[0]!, titleScore: NaN }], 36000)).toThrow()
    expect(() => rankCandidates(evidence, 36000, { ...policy, minimumLead: Infinity })).toThrow()
    expect(() => chooseCandidate([{ ...ranked[0]!, confidence: NaN }], 36000)).toThrow()
  })

  it('uses an explicitly trusted identifier to distinguish equally ranked editions', () => {
    const ranked = rankBookCandidates([product('B00FIRST01'), product('B00TRUST01')], {
      title: 'Book',
      authors: ['An Author'],
      durationSeconds: 36000,
      trustedAsin: 'B00TRUST01',
    })
    expect(chooseCandidate(ranked, 36000).match?.asin).toBe('B00TRUST01')
    expect(chooseCandidate(ranked, 36000, REPAIR_MATCH_POLICY).match).toBeNull()
  })

  it('does not automatically accept contradictory identity under an advisory scoring policy', () => {
    const policy = { ...REPAIR_MATCH_POLICY, automaticMinimum: 0.5, allowAutomaticSelection: true }
    const ranked = rankBookCandidates(
      [product('B00MATCH01')],
      { title: 'Wrong', authors: ['Wrong'], durationSeconds: 36000 },
      policy,
    )
    expect(ranked[0]?.confidence).toBeCloseTo(0.7)
    expect(ranked[0]?.canAutomaticallySelect).toBe(false)
    expect(chooseCandidate(ranked, 36000, policy).match).toBeNull()
  })

  it('stops additional hydration when a screen cancels without mutating selection state', async () => {
    mocks.lookup.mockReset()
    let finish!: (value: unknown) => void
    mocks.lookup.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const controller = new AbortController()
    const task = prepareCandidates(
      [
        { ...product('B00MATCH01'), runtime: undefined },
        { ...product('B00MATCH02'), runtime: undefined },
      ],
      { title: 'Book', authors: ['An Author'] },
      { region: 'us', signal: controller.signal },
    )
    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    controller.abort()
    finish({ metadata: product('B00MATCH01') })
    const prepared = await task
    expect(prepared.incomplete).toBe(true)
    expect(mocks.lookup).toHaveBeenCalledTimes(1)
  })

  it('rejects a timed-out hydration instead of publishing a partially verified result pool', async () => {
    mocks.lookup.mockReset()
    let finish!: (value: unknown) => void
    mocks.lookup.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const controller = new AbortController()
    const task = prepareSearchMatches(
      [
        { ...product('B00MATCH01'), runtime: undefined },
        { ...product('B00MATCH02'), runtime: undefined },
      ],
      { title: 'Book', authors: ['An Author'], durationSeconds: 36000 },
      { region: 'us', signal: controller.signal },
    )
    controller.abort()
    finish({ metadata: product('B00MATCH01') })
    await expect(task).rejects.toMatchObject({ name: 'AbortError' })
    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    await expect(
      prepareSearchMatches([], {}, { region: 'us', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
