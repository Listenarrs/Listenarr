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
  incomingBook,
  openLibraryImport,
  pauseClock,
  stubScanFolders,
  toast,
} from './support/library-import-scan-helpers.js'

// The fade of the old rows (NEWER_RESULTS_FADE_MS)
const FADE_MS = 300
const GONE_TOAST = 'The results of Incoming are no longer on the server'

const refreshing = (page: Page) => page.getByTestId('results-refreshing')
const resultsGone = (page: Page) => page.getByTestId('results-gone')
const foundBook = (page: Page) => page.getByText('Found Book', { exact: true })
const startMatching = (page: Page) =>
  page.locator('.footer-center button', { hasText: 'Start Matching' })
// A tab shown again: one of the moments the page asks the server about the folder shown
const askServerAgain = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

test.describe('Library Import rows the server no longer has results for (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
  })

  test('fades the rows out, shows the panel and says so once the server restarted', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    await expect(foundBook(page)).toBeVisible()
    await pauseClock(page)

    api.serverLosesResults(incoming.id)
    await askServerAgain(page)

    await expect(refreshing(page)).toBeVisible()
    // The old rows are still there while they fade
    await expect(foundBook(page)).toBeAttached()
    await page.clock.runFor(FADE_MS)
    await expect(foundBook(page)).toHaveCount(0)
    await expect(resultsGone(page)).toContainText('Results no longer available')
    await expect(refreshing(page)).toHaveCount(0)
    await expect(toast(page)).toHaveText(new RegExp(GONE_TOAST))
  })

  test('waits for Start Matching to end before it clears the rows', async ({ page, api }) => {
    await page.clock.install()
    let endSearch!: () => void
    const searchHeld = new Promise<void>((resolve) => (endSearch = resolve))
    await api.stubSearch({ statusCode: 200, body: [] }, 'heldSearch')
    await page.route('**/api/v1/search', async (route) => {
      await searchHeld
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    })
    await openLibraryImport(page, api)
    await startMatching(page).click()
    await pauseClock(page)

    api.serverLosesResults(incoming.id)
    await askServerAgain(page)
    await page.clock.runFor(FADE_MS)
    await expect(foundBook(page)).toBeVisible()
    await expect(resultsGone(page)).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)

    endSearch()
    await expect(refreshing(page)).toBeVisible()
    await page.clock.runFor(FADE_MS)
    await expect(resultsGone(page)).toBeVisible()
    await expect(foundBook(page)).toHaveCount(0)
    await expect(toast(page)).toHaveText(new RegExp(GONE_TOAST))
  })
})
