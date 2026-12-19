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
import type { Page, Request } from '@playwright/test'
import type { ApiStubs } from '../support/api-stubs.js'
import {
  incoming,
  incomingBook,
  openLibraryImport,
  pauseClock,
  stubScanFolders,
  toast,
} from './support/library-import-scan-helpers.js'

// The reveal of the results area: its line stays readable for 300 ms, then fades over 200 ms
const REVEAL_MS = 500
// Coming back to the page it stays 1.5 s (returnHoldMs), then fades over 200 ms
const RETURN_REVEAL_MS = 1700
const WAIT = 'Wait: the results are being updated'
const NEWER_LINE = 'Newer scan results from another browser: 1 unmatched file'

const newerBook = libraryImportUnmatchedFixture({
  fullPath: '/incoming/Author/Newer Book/Newer Book.m4b',
  relativePath: 'Author/Newer Book',
  bookFolder: '/incoming/Author/Newer Book',
  title: 'Newer Book',
  author: 'Author',
})

const revealLine = (page: Page) => page.getByTestId('results-reveal-found')
const importButton = (page: Page) => page.locator('.footer-right button.btn-primary')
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
// The server may be slow: what the page asked while the user was away is waited for by what it
// answered, not by time
const SLOW_SERVER = { timeout: 30_000 }
// A query of the job event service for a folder's saved results
const asksFolderResults = (request: Request) =>
  request.url().endsWith('/job-events/queries') &&
  request.method() === 'POST' &&
  JSON.parse(request.postData() ?? '{}').query === 'folderResults'
const askServerAgain = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

// The page, away from Library Import, is asked to look again: it asks the server for the folder,
// finds a newer scan, and loads the folder's new results. How many questions that takes depends on
// the timing (a question asked while another is open is asked again once it is answered), so what is
// waited for is the end of them: at least the two, none still open, and none new asked since.
// Returning before they have been handled would play the change in front of the user (the short
// reveal), not as a return
async function askAwayAndWaitForTheAnswers(page: Page) {
  const MIN_QUESTIONS = 2
  const isFolderResults = (request: Request) => asksFolderResults(request)
  let asked = 0
  let open = 0
  const onRequest = (request: Request) => {
    if (!isFolderResults(request)) return
    asked++
    open++
  }
  const onEnd = (request: Request) => {
    if (isFolderResults(request)) open--
  }
  page.on('request', onRequest)
  page.on('requestfinished', onEnd)
  page.on('requestfailed', onEnd)
  await askServerAgain(page)
  await expect.poll(() => asked >= MIN_QUESTIONS && open === 0, SLOW_SERVER).toBe(true)
  // Their handling, in the page, may ask once more: it is seen here before going on
  const askedBefore = asked
  await page.evaluate(() => undefined)
  await page.evaluate(() => undefined)
  await expect.poll(() => open === 0 && asked === askedBefore, SLOW_SERVER).toBe(true)
  page.off('request', onRequest)
  page.off('requestfinished', onEnd)
  page.off('requestfailed', onEnd)
}

test.describe('Library Import results of a scan another browser ran (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
  })

  test('loads the newer scan results and says where they come from', async ({ page, api }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await pauseClock(page)

    await anotherBrowserFinished(page, api)
    await askServerAgain(page)

    await expect(revealLine(page)).toHaveText(NEWER_LINE)
    await expect(page.getByText('Newer Book', { exact: true })).toBeVisible()
    await expect(page.getByText('Found Book', { exact: true })).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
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
    await page.clock.runFor(REVEAL_MS)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await expect(revealLine(page)).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)

    endSearch()
    await expect(revealLine(page)).toHaveText(NEWER_LINE)
    await expect(page.getByText('Newer Book', { exact: true })).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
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
    await askAwayAndWaitForTheAnswers(page)
    await expect(toast(page)).toHaveCount(0)

    await page.goBack()

    // The clock stays paused while the page loads the folder again: its timers are what ends the line,
    // and a slow server must not use them up before the line shows
    await expect(revealLine(page)).toHaveText(NEWER_LINE, SLOW_SERVER)
    await expect(page.getByText('Newer Book', { exact: true })).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
  })

  // Coming back, the line stays readable longer than after a scan ended in front of the user, and
  // nothing can be started on the rows meanwhile
  test('keeps the line for the return hold and the footer disabled while it lasts', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await page.evaluate(() => {
      history.pushState({}, '', '/jobs')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page.locator('select.folder-select')).toHaveCount(0)
    await pauseClock(page)
    await anotherBrowserFinished(page, api)
    await askAwayAndWaitForTheAnswers(page)

    await page.goBack()

    // The clock stays paused until the line shows, however slow the server is
    await expect(revealLine(page)).toHaveText(NEWER_LINE, SLOW_SERVER)
    await expect(startMatching(page)).toBeDisabled()
    await expect(page.getByTestId('footer-start-matching-wrap')).toHaveAttribute('title', WAIT)
    await expect(importButton(page)).toBeDisabled()
    await expect(page.getByTestId('footer-import-wrap')).toHaveAttribute('title', WAIT)
    // Past the book search's 500 ms: still there
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveText(NEWER_LINE)
    await expect(startMatching(page)).toBeDisabled()
    await page.clock.runFor(RETURN_REVEAL_MS - REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
    await expect(startMatching(page)).toBeEnabled()
    await expect(page.getByTestId('footer-start-matching-wrap')).not.toHaveAttribute('title', /.+/)
  })

  // The folder loads slowly on the return: the wheel is up for longer than the hold. The line is
  // read for its whole hold once the wheel is gone, not for what the wheel left of it
  test('holds the return line for its whole time after the wheel of a slow load', async ({
    page,
    api,
  }) => {
    const SLOW_LOAD_MS = 1_500
    const STEP_MS = 100
    await page.clock.install()
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await page.evaluate(() => {
      history.pushState({}, '', '/jobs')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await expect(page.locator('select.folder-select')).toHaveCount(0)
    await pauseClock(page)
    await anotherBrowserFinished(page, api)
    await askAwayAndWaitForTheAnswers(page)
    await page.route('**/api/v1/job-events/queries', async (route) => {
      if (asksFolderResults(route.request()))
        await new Promise((resolve) => setTimeout(resolve, SLOW_LOAD_MS))
      await route.fallback()
    })

    await page.goBack()
    // The page clock runs on while the wheel is up, as a user's time does
    const wheel = page.getByTestId('results-reveal-pending-text')
    await expect(wheel).toBeVisible(SLOW_SERVER)
    while ((await wheel.count()) > 0) await page.clock.runFor(STEP_MS)

    await expect(revealLine(page)).toHaveText(NEWER_LINE)
    await page.clock.runFor(RETURN_REVEAL_MS - REVEAL_MS - STEP_MS)
    await expect(revealLine(page)).toHaveText(NEWER_LINE)
    await page.clock.runFor(REVEAL_MS + STEP_MS)
    await expect(revealLine(page)).toHaveCount(0)
  })
})
