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
import { describe, expect, it } from 'vitest'
import {
  isOwnResultsArea,
  isWaitingElsewhere,
  resultsAreaOf,
  resultsAreaReveal,
  scanEndReveal,
  sameResultsArea,
  scanningLine,
  type ResultsAreaInputs,
} from '@/utils/libraryImportResultsArea'
import type { LibraryImportScanTask } from '@/utils/libraryImportScanTask'

const FINISHED_AT = '2026-10-21T10:05:00Z'
const FINISHED_MS = Date.parse(FINISHED_AT)

function scan(extra: Partial<LibraryImportScanTask> = {}): LibraryImportScanTask {
  return {
    jobExternalId: 'job-1',
    rootFolderId: 1,
    folderName: 'Folder 1',
    status: 'done',
    startedAt: '2026-10-21T10:00:00Z',
    finishedAt: FINISHED_AT,
    error: null,
    itemCount: 3,
    ...extra,
  }
}

function inputs(extra: Partial<ResultsAreaInputs> = {}): ResultsAreaInputs {
  return {
    folderId: 1,
    rowCount: 0,
    resultsLoaded: false,
    rowsScannedAt: null,
    goneFolderId: null,
    ownScan: null,
    scans: [],
    pending: null,
    ...extra,
  }
}

describe('the state of the results area', () => {
  it('has no results yet for a folder never scanned', () => {
    expect(resultsAreaOf(inputs())).toEqual({ kind: 'none', scanId: null, at: null })
  })

  it('shows the rows, dated by the scan they come from', () => {
    const state = resultsAreaOf(
      inputs({ rowCount: 2, resultsLoaded: true, rowsScannedAt: FINISHED_AT }),
    )
    expect(state).toEqual({ kind: 'rows', scanId: null, at: FINISHED_MS })
  })

  it('says all files are in the library once results came with no rows', () => {
    const state = resultsAreaOf(inputs({ resultsLoaded: true, rowsScannedAt: FINISHED_AT }))
    expect(state).toEqual({ kind: 'empty', scanId: null, at: FINISHED_MS })
  })

  it('says it too when the latest scan found nothing, whatever rows were loaded', () => {
    const state = resultsAreaOf(inputs({ scans: [scan({ itemCount: 0 })] }))
    expect(state).toEqual({ kind: 'empty', scanId: null, at: FINISHED_MS })
  })

  it.each(['expired', 'invalid'] as const)(
    'says the results are gone for a %s scan with no rows',
    (status) => {
      const state = resultsAreaOf(inputs({ scans: [scan({ status })] }))
      expect(state).toEqual({ kind: 'gone', scanId: null, at: null })
    },
  )

  it('keeps the rows when the latest scan turned invalid: the server is asked first', () => {
    const state = resultsAreaOf(
      inputs({
        rowCount: 2,
        resultsLoaded: true,
        rowsScannedAt: FINISHED_AT,
        scans: [scan({ status: 'invalid' })],
      }),
    )
    expect(state.kind).toBe('rows')
  })

  it('says the results are gone for the folder whose rows were cleared', () => {
    expect(resultsAreaOf(inputs({ goneFolderId: 1 })).kind).toBe('gone')
    expect(resultsAreaOf(inputs({ goneFolderId: 2 })).kind).toBe('none')
  })

  it.each(['failed', 'canceled'] as const)(
    'shows a %s latest scan in place of the rows',
    (status) => {
      const state = resultsAreaOf(
        inputs({ rowCount: 2, resultsLoaded: true, scans: [scan({ status, jobExternalId: 'x' })] }),
      )
      expect(state).toEqual({ kind: status, scanId: 'x', at: null })
    },
  )

  it('is scanning while this browser or another one scans the folder', () => {
    const own = scan({ status: 'running', jobExternalId: 'own' })
    const elsewhere = scan({ status: 'running', jobExternalId: 'else', startedElsewhere: true })
    expect(resultsAreaOf(inputs({ ownScan: own, scans: [own] }))).toEqual({
      kind: 'scanning',
      scanId: 'own',
      at: null,
    })
    expect(resultsAreaOf(inputs({ scans: [elsewhere] }))).toEqual({
      kind: 'scanning',
      scanId: 'else',
      at: null,
    })
  })

  it("ignores an active scan of the history that is not another browser's", () => {
    const olderOwn = scan({ status: 'running', jobExternalId: 'older-own' })
    expect(resultsAreaOf(inputs({ scans: [olderOwn] })).kind).toBe('none')
  })

  it('ignores the own scan of another folder', () => {
    const own = scan({ status: 'running', rootFolderId: 2 })
    expect(resultsAreaOf(inputs({ ownScan: own, scans: [own] })).kind).toBe('none')
  })

  it('predicts the rows, or none, of results about to be loaded', () => {
    const withFiles = inputs({ pending: { change: 'load', at: FINISHED_MS, itemCount: 2 } })
    expect(resultsAreaOf(withFiles)).toEqual({ kind: 'rows', scanId: null, at: FINISHED_MS })
    const withNone = inputs({ pending: { change: 'load', at: FINISHED_MS, itemCount: 0 } })
    expect(resultsAreaOf(withNone).kind).toBe('empty')
    expect(resultsAreaOf(inputs({ rowCount: 2, pending: { change: 'clear' } })).kind).toBe('gone')
  })

  it('compares two states by what they show and the scan behind them', () => {
    const rows = { kind: 'rows', scanId: null, at: 1 } as const
    expect(sameResultsArea(rows, { ...rows })).toBe(true)
    expect(sameResultsArea(rows, { ...rows, at: 2 })).toBe(false)
    expect(sameResultsArea(rows, { kind: 'empty', scanId: null, at: 1 })).toBe(false)
    expect(sameResultsArea(null, rows)).toBe(false)
  })
})

describe('whose action a state is', () => {
  it("is the user's when this browser ran the scan behind it", () => {
    const own = scan({ status: 'failed', jobExternalId: 'own' })
    expect(isOwnResultsArea({ kind: 'failed', scanId: 'own', at: null }, [own])).toBe(true)
    const elsewhere = scan({ status: 'failed', jobExternalId: 'else', startedElsewhere: true })
    expect(isOwnResultsArea({ kind: 'failed', scanId: 'else', at: null }, [elsewhere])).toBe(false)
  })

  it("is not the user's for a scan of this browser canceled from another one", () => {
    const canceled = scan({ status: 'canceled', errorReason: 'canceled-elsewhere' })
    expect(isOwnResultsArea({ kind: 'canceled', scanId: 'job-1', at: null }, [canceled])).toBe(
      false,
    )
  })

  it("is the user's for a scan of another browser that he canceled from this one", () => {
    const canceled = scan({
      status: 'canceled',
      errorReason: 'canceled-here',
      startedElsewhere: true,
    })
    const state = { kind: 'canceled', scanId: 'job-1', at: null } as const

    expect(isOwnResultsArea(state, [canceled])).toBe(true)
    expect(resultsAreaReveal(state, 'Folder 1', [canceled], 0)?.text).toBe('Scan canceled')
  })

  it("is the user's for results of an own scan, not for those of another browser's", () => {
    expect(isOwnResultsArea({ kind: 'rows', scanId: null, at: FINISHED_MS }, [scan()])).toBe(true)
    const elsewhere = scan({ startedElsewhere: true })
    expect(isOwnResultsArea({ kind: 'rows', scanId: null, at: FINISHED_MS }, [elsewhere])).toBe(
      false,
    )
  })

  it('has no news to tell of a folder with no results', () => {
    expect(isOwnResultsArea({ kind: 'none', scanId: null, at: null }, [])).toBe(true)
  })

  it("is nobody's for results gone", () => {
    expect(isOwnResultsArea({ kind: 'gone', scanId: null, at: null }, [scan()])).toBe(false)
  })

  it('knows a scan of another browser still waiting for its turn', () => {
    const queued = scan({ status: 'queued', startedElsewhere: true })
    const state = { kind: 'scanning', scanId: 'job-1', at: null } as const
    expect(isWaitingElsewhere(state, [queued])).toBe(true)
    expect(isWaitingElsewhere(state, [{ ...queued, status: 'running' }])).toBe(false)
  })

  it('knows a scan of another browser found running when the page opened', () => {
    const found = scan({ status: 'running', startedElsewhere: true, foundAtOpenActive: true })
    const state = { kind: 'scanning', scanId: 'job-1', at: null } as const
    expect(isWaitingElsewhere(state, [found])).toBe(true)
  })
})

// What the user is told when the area changes: the wheel's line while a scan runs, the reveal's line
// and its tone when it ends, from his own scan or from another browser's
describe('what the results area says', () => {
  const folderName = 'Folder 1'
  const own = { startedElsewhere: false }
  const elsewhere = { startedElsewhere: true }

  describe('the reveal', () => {
    it.each([
      [own, 'Found 1 unmatched file'],
      [elsewhere, 'Newer scan results from another browser: 1 unmatched file'],
    ] as const)('counts a single file in the singular, for a scan %j', (whose, text) => {
      const state = { kind: 'rows' as const, scanId: null, at: FINISHED_MS }
      expect(
        resultsAreaReveal(state, folderName, [scan({ status: 'done', ...whose })], 1)?.text,
      ).toBe(text)
    })

    it.each([
      ['rows', own, 'Found 3 unmatched files', 'success'],
      ['rows', elsewhere, 'Newer scan results from another browser: 3 unmatched files', 'success'],
      ['empty', own, 'All files are in your library', 'success'],
      [
        'empty',
        elsewhere,
        'All files are in your library, says a newer scan from another browser',
        'success',
      ],
      ['gone', own, 'Results no longer available: the server no longer has them', 'warning'],
      ['canceled', own, 'Scan canceled', 'warning'],
      ['canceled', elsewhere, 'Canceled from another browser', 'warning'],
      // The generic reason is the line itself, not repeated after it
      ['failed', own, 'Scan failed', 'warning'],
      ['failed', elsewhere, 'A scan from another browser failed', 'warning'],
    ] as const)('says %s of a scan %j', (kind, whose, text, tone) => {
      const status = kind === 'failed' || kind === 'canceled' ? kind : 'done'
      const state = {
        kind,
        scanId: kind === 'failed' || kind === 'canceled' ? 'job-1' : null,
        at: kind === 'rows' || kind === 'empty' ? FINISHED_MS : null,
      }
      expect(resultsAreaReveal(state, folderName, [scan({ status, ...whose })], 3)).toEqual({
        text,
        tone,
      })
    })

    it("says a scan canceled from another browser, though it is this browser's, as another browser's", () => {
      const state = { kind: 'canceled', scanId: 'job-1', at: null } as const
      const canceled = scan({ status: 'canceled', errorReason: 'canceled-elsewhere' })
      expect(resultsAreaReveal(state, folderName, [canceled], 0)?.text).toBe(
        'Canceled from another browser',
      )
    })

    it.each(['none', 'scanning'] as const)('has nothing to say of %s', (kind) => {
      expect(resultsAreaReveal({ kind, scanId: null, at: null }, folderName, [], 0)).toBeNull()
    })
  })

  describe('the wheel', () => {
    it.each([
      [{ startedElsewhere: true }, 'Another browser is scanning Folder 1…'],
      [{ joined: true }, 'Following the scan another browser started on Folder 1…'],
      [{}, 'Scanning Folder 1…'],
    ])('says %j', (whose, text) => {
      expect(scanningLine(whose, folderName)).toBe(text)
    })

    it('says nothing of a scan that is not known', () => {
      expect(scanningLine(undefined, folderName)).toBeNull()
    })
  })
})

describe('what a scan that ended says', () => {
  it.each([
    [{ status: 'done', itemCount: 2 }, 'Found 2 unmatched files', 'success'],
    [{ status: 'done', itemCount: 0 }, 'All files are in your library', 'success'],
    [{ status: 'failed' }, 'Scan failed', 'warning'],
    [{ status: 'canceled' }, 'Scan canceled', 'warning'],
    [
      { status: 'replaced' },
      'Results no longer available: the server no longer has them',
      'warning',
    ],
    [
      { status: 'invalid' },
      'Results no longer available: the server no longer has them',
      'warning',
    ],
  ] as const)('says %j', (extra, text, tone) => {
    expect(scanEndReveal(scan({ ...extra, startedElsewhere: false }), 'Folder 1')).toEqual({
      text,
      tone,
    })
  })

  it('says nothing of a scan that still runs', () => {
    expect(scanEndReveal(scan({ status: 'running' }), 'Folder 1')).toBeNull()
  })
})
