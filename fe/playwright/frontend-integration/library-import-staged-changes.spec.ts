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
  archive,
  folderSelect,
  incoming,
  incomingBook,
  openLibraryImport,
  pauseClock,
  scanError,
  scanningPanel,
  stubScanFolders,
  toast,
} from './support/library-import-scan-helpers.js'

// The fade of what was shown (RESULTS_FADE_MS)
const FADE_MS = 300

const refreshing = (page: Page) => page.getByTestId('results-refreshing')
// A tab shown again: one of the moments the page asks the server about the folder shown
const askServerAgain = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

test.describe('Library Import changes of the results area the user did not cause (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
  })

  test('stages "All files are in your library" when a scan from elsewhere found nothing', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // The server holds no results for the folder: it was never scanned
    api.serverLosesResults(incoming.id)
    await openLibraryImport(page, api)
    await expect(page.getByText('No scan results yet')).toBeVisible()
    await pauseClock(page)

    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    scan.finish([])
    await askServerAgain(page)

    await expect(refreshing(page)).toBeVisible()
    // What was shown stays while it fades
    await expect(page.getByText('No scan results yet')).toBeAttached()
    await page.clock.runFor(FADE_MS)
    await expect(page.getByText('All files are in your library')).toBeVisible()
    await expect(refreshing(page)).toHaveCount(0)
    await expect(toast(page)).toHaveText(/A newer scan of Incoming found no unmatched files/)
  })

  test('stages "Scanning…" when another browser starts a scan of the folder shown', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await pauseClock(page)

    await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', { startedElsewhere: true })
    await askServerAgain(page)

    await expect(refreshing(page)).toBeVisible()
    await expect(page.getByText('Found Book', { exact: true })).toBeAttached()
    await page.clock.runFor(FADE_MS)
    await expect(scanningPanel(page)).toBeVisible()
    await expect(toast(page)).toHaveText(/Another browser is scanning Incoming/)
  })

  // A slow server answers the list of jobs after the folder was shown: what it brings is what the
  // page opened to see (and may be joined by a Scan at once), not news
  test('does not stage a scan from elsewhere that the late job list brings at the open', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
    await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', { startedElsewhere: true })
    let releaseList!: () => void
    const listHeld = new Promise<void>((resolve) => (releaseList = resolve))
    await page.route('**/api/v1/rootfolders/unmatched-jobs', async (route) => {
      await listHeld
      await route.fallback()
    })
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await pauseClock(page)

    releaseList()

    await expect(scanningPanel(page)).toBeVisible()
    await page.clock.runFor(FADE_MS)
    await expect(refreshing(page)).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)
  })

  test('stages a change of a folder that happened while another folder was shown', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    // Archive seen once, then Incoming shown again
    await folderSelect(page).selectOption(String(archive.id))
    await expect(page.getByText('All files are in your library')).toBeVisible()
    await folderSelect(page).selectOption(String(incoming.id))
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await pauseClock(page)

    const scan = await api.stubLibraryImportScanJob(archive.id, 'archive-elsewhere', {
      startedElsewhere: true,
    })
    scan.fail('The folder could not be read', 'folder-unavailable')
    await askServerAgain(page)
    // Incoming is the folder shown: nothing happens to it
    await page.clock.runFor(FADE_MS)
    await expect(refreshing(page)).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)

    await folderSelect(page).selectOption(String(archive.id))

    await expect(refreshing(page)).toBeVisible()
    await page.clock.runFor(FADE_MS)
    await expect(scanError(page)).toBeVisible()
    await expect(toast(page)).toHaveText(
      /A scan of Archive from another browser failed: Folder became unavailable/,
    )
  })
})
