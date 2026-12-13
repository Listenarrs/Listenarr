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
import { expect, test } from '../support/test.js'
import type { Page } from '@playwright/test'
import {
  incoming,
  openLibraryImport,
  pauseClock,
  SCAN_POLL_MS,
  SCAN_ROUND_MS,
  signedIn,
  startScan,
  stubScanFolders,
  toast,
  waitForScanStatus,
} from './support/library-import-scan-helpers.js'

// The reveal of the results area: its line stays readable for 300 ms, then fades over 200 ms
const REVEAL_MS = 500
const GONE_LINE = 'Results no longer available: the server no longer has them'

const revealLine = (page: Page) => page.getByTestId('results-reveal-found')

// The server tells the page a job it holds changed (SignalR UnmatchedScanJobChanged); these stubs
// have no hub, so the page finds out at its next round, 30 s later (the safety net under the event)
test.describe('Library Import scans the server dropped, found at the page round (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubAccount(signedIn)
  })

  test('stages "Results no longer available" when the scan that found nothing expired', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await pauseClock(page)

    scan.expire()
    await page.clock.runFor(SCAN_ROUND_MS)

    await expect(revealLine(page)).toHaveText(GONE_LINE)
    await expect(page.getByTestId('results-gone')).toContainText('Results no longer available')
    await expect(toast(page)).toHaveCount(0)
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
    await waitForScanStatus(page, 'expired')
  })

  test('shows a scan the server replaced as stale on the Jobs page', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await page.goto('/jobs')
    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(row.getByTestId('job-action')).toBeEnabled()

    scan.replace('another-browser-scan')
    await page.clock.runFor(SCAN_ROUND_MS)

    await expect(row.getByTestId('job-action')).toBeDisabled()
    await expect(row.locator('.job-action-wrap')).toHaveAttribute(
      'title',
      /this scan was replaced by a more recent scan of the same folder/,
    )
  })
})
