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
import { clearableScan, staleScanIds } from '@/utils/libraryImportScanStaleness'
import type { ScanTaskStatus } from '@/utils/libraryImportScanTask'

const scan = (jobExternalId: string, rootFolderId: number, status: ScanTaskStatus = 'done') => ({
  jobExternalId,
  rootFolderId,
  status,
})

describe('staleScanIds', () => {
  // The server says it: these jobs have no results to show any more
  it.each(['replaced', 'expired', 'invalid'] as const)(
    'takes a %s scan for stale, even the latest of its folder',
    (status) => {
      expect([...staleScanIds([scan('a1', 1, status), scan('b1', 2)])]).toEqual(['a1'])
    },
  )

  // Nothing to lose in an older failed or canceled scan once the folder has a newer one: superseded
  it.each(['failed', 'canceled'] as const)(
    'takes an older %s scan of a folder that has a newer scan for stale',
    (status) => {
      // Newest first, as the session lists them
      const sessionScans = [scan('a2', 1), scan('b1', 2), scan('a1', 1, status)]

      expect([...staleScanIds(sessionScans)]).toEqual(['a1'])
    },
  )

  it.each(['failed', 'canceled'] as const)(
    'keeps the latest %s scan of a folder current: it is what the folder shows',
    (status) => {
      expect([...staleScanIds([scan('a1', 1, status), scan('b1', 2, status)])]).toEqual([])
    },
  )

  // The server still has its results: only the server says otherwise, the page does not infer it
  it('keeps an older done scan current even when the newer scan of its folder failed', () => {
    const sessionScans = [scan('a2', 1, 'failed'), scan('a1', 1, 'done')]

    expect([...staleScanIds(sessionScans)]).toEqual([])
  })

  it('keeps an older done scan current even when the newer scan of its folder is done too', () => {
    expect([...staleScanIds([scan('a2', 1), scan('a1', 1)])]).toEqual([])
  })

  // Not over: it can still end any way
  it.each(['starting', 'queued', 'running', 'canceling'] as const)(
    'never takes a %s scan for stale',
    (status) => {
      expect([...staleScanIds([scan('a2', 1), scan('a1', 1, status)])]).toEqual([])
    },
  )

  it('counts a newer scan that is still starting as a newer job of its folder', () => {
    const sessionScans = [scan('a2', 1, 'starting'), scan('a1', 1, 'failed')]

    expect([...staleScanIds(sessionScans)]).toEqual(['a1'])
  })
})

describe('clearableScan', () => {
  // Erased, its cancel would never be sent again: the server could run the scan the user canceled
  it('keeps a scan whose cancel the server has not answered out', () => {
    expect(clearableScan(scan('a', 1, 'canceling'))).toBe(false)
  })

  it.each(['done', 'failed', 'canceled', 'replaced', 'expired', 'invalid', 'running'] as const)(
    'lets a %s scan go',
    (status) => {
      expect(clearableScan(scan('a', 1, status))).toBe(true)
    },
  )

  it('lets an unknown scan go: nothing to keep', () => {
    expect(clearableScan(undefined)).toBe(true)
  })
})
