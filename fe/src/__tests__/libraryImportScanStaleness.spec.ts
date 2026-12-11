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
import { staleScanIds } from '@/utils/libraryImportScanStaleness'

const scan = (jobExternalId: string, rootFolderId: number, resultsGone = false) => ({
  jobExternalId,
  rootFolderId,
  resultsGone,
})

describe('staleScanIds', () => {
  it('takes the latest scan of each folder for current, and the older ones for stale', () => {
    // Newest first, as the session lists them
    const sessionScans = [scan('a2', 1), scan('b1', 2), scan('a1', 1), scan('a0', 1)]

    expect([...staleScanIds(sessionScans)].sort()).toEqual(['a0', 'a1'])
  })

  // Stale is final: a scan once stale stays stale, even when the newer scan of its folder is gone
  it('keeps a scan that was stale stale, even now the latest of its folder', () => {
    const sessionScans = [{ ...scan('a1', 1), stale: true }, scan('b1', 2)]

    expect([...staleScanIds(sessionScans)]).toEqual(['a1'])
  })

  it('takes a scan whose results the server lost for stale, even the latest of its folder', () => {
    const sessionScans = [scan('a1', 1, true), scan('b1', 2)]

    expect([...staleScanIds(sessionScans)]).toEqual(['a1'])
  })

  // A scan the server may not have (still starting, or canceled before its start was answered)
  // replaces nothing: refused or never arrived, it never existed
  it.each([
    ['still starting', { status: 'starting' as const }],
    [
      'canceled before its start was answered',
      { status: 'canceled' as const, cancelUnconfirmed: true },
    ],
    [
      'refused or interrupted at its start',
      { status: 'failed' as const, neverReachedServer: true },
    ],
  ])('leaves the earlier scans of its folder current while a newer one is %s', (_, newer) => {
    const staleIds = staleScanIds([
      { jobExternalId: 'newer', rootFolderId: 1, ...newer },
      { jobExternalId: 'earlier', rootFolderId: 1, status: 'done' },
    ])

    expect([...staleIds]).toEqual([])
  })
})
