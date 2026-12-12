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
  endedScanPatch,
  serverStatusKind,
  type ScanServerState,
} from '@/utils/libraryImportScanServerState'
import { SCAN_CANCELED_ELSEWHERE, SCAN_CANCELED_HERE } from '@/utils/libraryImportScanFailure'

describe('serverStatusKind', () => {
  it.each([
    ['Queued', 'queued'],
    ['Processing', 'running'],
    ['Completed', 'completed'],
    ['Failed', 'failed'],
    ['Canceled', 'canceled'],
    ['Replaced', 'replaced'],
    ['Expired', 'expired'],
  ])('reads the server status %s as %s', (serverStatus, kind) => {
    expect(serverStatusKind(serverStatus)).toBe(kind)
  })

  it.each([undefined, null, 7, 'Paused', 'completed'])(
    'reads %s as no state the page knows',
    (unknownStatus) => {
      expect(serverStatusKind(unknownStatus)).toBeNull()
    },
  )
})

describe('endedScanPatch', () => {
  const at = '2026-10-21T10:42:00.000Z'

  it.each<[ScanServerState, boolean, object]>([
    [
      { kind: 'failed', error: 'It broke', reason: 'folder-changed' },
      false,
      { status: 'failed', error: 'It broke', errorReason: 'folder-changed', finishedAt: at },
    ],
    [
      { kind: 'canceled' },
      false,
      { status: 'canceled', error: null, errorReason: SCAN_CANCELED_ELSEWHERE, finishedAt: at },
    ],
    [
      { kind: 'canceled' },
      true,
      { status: 'canceled', error: null, errorReason: SCAN_CANCELED_HERE, finishedAt: at },
    ],
    [{ kind: 'replaced', replacedBy: 'newer' }, false, { status: 'replaced', replacedBy: 'newer' }],
    [{ kind: 'expired' }, false, { status: 'expired' }],
    [{ kind: 'invalid' }, false, { status: 'invalid' }],
  ])('turns %j (canceled by this browser: %s) into the scan it leaves', (state, here, patch) => {
    expect(endedScanPatch(state, here, at)).toEqual(patch)
  })

  // A job that completed is shown through its results, by the module that has the rows
  it.each<ScanServerState>([{ kind: 'queued' }, { kind: 'running' }])(
    'leaves a scan that is still on the server alone (%j)',
    (state) => {
      expect(endedScanPatch(state, false, at)).toBeNull()
    },
  )
})
