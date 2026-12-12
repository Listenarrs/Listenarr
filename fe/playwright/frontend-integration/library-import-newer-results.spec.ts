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
import { libraryImportUnmatchedFixture } from '../support/api-stubs.js'
import { expect, test } from '../support/test.js'
import type { Page } from '@playwright/test'
import type { ApiStubs } from '../support/api-stubs.js'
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
const NEWER_TOAST = 'Newer scan results received for Incoming'

const newerBook = libraryImportUnmatchedFixture({
  fullPath: '/incoming/Author/Newer Book/Newer Book.m4b',
  relativePath: 'Author/Newer Book',
  bookFolder: '/incoming/Author/Newer Book',
  title: 'Newer Book',
  author: 'Author',
})

const refreshing = (page: Page) => page.getByTestId('results-refreshing')
const startMatching = (page: Page) =>
  page.locator('.footer-center button', { hasText: 'Start Matching' })

// Another browser scanned Incoming and finished: the server holds its job and its results now, and
// the page is told by the moment it asks (a tab shown again)
async function anotherBrowserFinished(page: Page, api: ApiStubs) {
  const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
    startedElsewhere: true,
  })
  scan.finish([newerBook])
  await api.stubLibraryImportSavedResults(
    incoming.id,
    [newerBook],
    'savedNewer',
    undefined,
    new Date().toISOString(),
  )
}
const askServerAgain = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

test.describe('Library Import results of a scan another browser ran (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
  })

  test('fades the rows, loads the newer scan results and says so', async ({ page, api }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await pauseClock(page)

    await anotherBrowserFinished(page, api)
    await askServerAgain(page)

    await expect(refreshing(page)).toBeVisible()
    // The old rows are still there while they fade
    await expect(page.getByText('Found Book', { exact: true })).toBeAttached()
    await page.clock.runFor(FADE_MS)
    await expect(page.getByText('Newer Book', { exact: true })).toBeVisible()
    await expect(page.getByText('Found Book', { exact: true })).toHaveCount(0)
    await expect(refreshing(page)).toHaveCount(0)
    await expect(toast(page)).toHaveText(new RegExp(NEWER_TOAST))
  })

  test('waits for Start Matching to end before it replaces the rows', async ({ page, api }) => {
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

    await anotherBrowserFinished(page, api)
    await askServerAgain(page)
    await page.clock.runFor(FADE_MS)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await expect(refreshing(page)).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)

    endSearch()
    await expect(refreshing(page)).toBeVisible()
    await page.clock.runFor(FADE_MS)
    await expect(page.getByText('Newer Book', { exact: true })).toBeVisible()
    await expect(toast(page)).toHaveText(new RegExp(NEWER_TOAST))
  })

  test('plays the change when the user comes back to the page after it landed', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()

    // Away on the Jobs page (the app stays loaded): the results change plainly, nobody sees them
    await page.evaluate(() => {
      history.pushState({}, '', '/jobs')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    // Library Import is gone (the address changed at once, the page change takes a moment)
    await expect(page.locator('select.folder-select')).toHaveCount(0)
    await pauseClock(page)
    await anotherBrowserFinished(page, api)
    await askServerAgain(page)
    await page.clock.runFor(FADE_MS)
    await expect(toast(page)).toHaveCount(0)

    await page.goBack()

    await expect(refreshing(page)).toBeVisible()
    await page.clock.runFor(FADE_MS)
    await expect(page.getByText('Newer Book', { exact: true })).toBeVisible()
    await expect(toast(page)).toHaveText(new RegExp(NEWER_TOAST))
  })
})
