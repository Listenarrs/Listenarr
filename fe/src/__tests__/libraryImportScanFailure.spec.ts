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
import { describeScanFailure } from '@/utils/libraryImportScanFailure'

describe('describeScanFailure', () => {
  // The server refused the start: its own words name what is wrong with the folder
  it("gives the server's message for a folder it refused to scan at the start", () => {
    expect(
      describeScanFailure({
        status: 'failed',
        error: 'This folder is not currently available.',
        errorReason: 'folder-inaccessible',
        startRefused: true,
      }),
    ).toEqual({
      reason: 'Folder not accessible',
      description: 'This folder is not currently available.',
    })
  })

  // During the scan the server's error is a generic one: the page's own words say more
  it('explains a folder that could not be opened during the scan', () => {
    expect(
      describeScanFailure({
        status: 'failed',
        error: 'The unmatched scan failed. Review the server logs for details.',
        errorReason: 'folder-inaccessible',
      }).description,
    ).toContain('Check that it exists')
  })

  it('says who canceled a scan: this browser, another tab of it, or another browser', () => {
    const reasonOf = (errorReason: string) =>
      describeScanFailure({ status: 'canceled', error: null, errorReason }).reason

    expect(reasonOf('canceled-here')).toBe('Scan canceled')
    expect(reasonOf('canceled-other-tab')).toBe('Scan canceled from another tab')
    expect(reasonOf('canceled-elsewhere')).toBe('Scan canceled from another browser')
  })

  // Five tries and no answer: the page gave up, and said so to the server
  it('says the server never answered a start the page gave up on', () => {
    expect(
      describeScanFailure({
        status: 'failed',
        error: null,
        errorReason: 'start-unanswered',
      }),
    ).toEqual({
      reason: 'Scan could not start',
      description:
        'The server did not answer the start of this scan, even after several tries. Scan again once the connection is back.',
    })
  })

  // The words of the server's own refusal are the ones to show, whatever the folder
  it("gives the server's message when it refused the start for another reason", () => {
    expect(
      describeScanFailure({
        status: 'failed',
        error: 'Database is busy',
        errorReason: 'start-failed',
      }),
    ).toEqual({ reason: 'Scan could not start', description: 'Database is busy' })
  })
})
