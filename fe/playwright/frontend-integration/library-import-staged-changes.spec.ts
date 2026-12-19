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
import type { Page, Request } from '@playwright/test'
import {
  archive,
  folderSelect,
  incoming,
  incomingBook,
  openLibraryImport,
  pauseClock,
  scanError,
  scanningWheel,
  stubScanFolders,
  toast,
  runUntil,
} from './support/library-import-scan-helpers.js'

// The reveal of the results area: its line stays readable for 300 ms, then fades over 200 ms
const REVEAL_MS = 500

// The line over the area when it was answered, and the wheel while it waits
// Which query of the job event service a request asks
const queryOf = (request: Request) => JSON.parse(request.postData() ?? '{}').query as string

const revealLine = (page: Page) => page.getByTestId('results-reveal-found')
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

    await expect(revealLine(page)).toHaveText(
      'All files are in your library, says a newer scan from another browser',
    )
    await expect(revealLine(page)).toHaveClass(/results-reveal-success/)
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
    // The line goes once its time has passed
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
  })

  test('shows the wheel with its line when another browser starts a scan of the folder shown', async ({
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

    await expect(scanningWheel(page)).toBeVisible()
    await expect(page.getByTestId('results-reveal-pending-text')).toHaveText(
      'Another browser is scanning Incoming…',
    )
    // What was shown stays under the wheel, greyed out and not clickable
    const rows = page.locator('.results-section')
    await expect(rows).toBeAttached()
    await expect(rows).toHaveCSS('opacity', '0.35')
    await expect(rows).toHaveCSS('pointer-events', 'none')
    await expect(toast(page)).toHaveCount(0)
    // The line sits on a card of its own: not transparent, whatever the rows behind
    const card = page.locator('.results-reveal-card').first()
    await expect(card).toBeVisible()
    await expect(card).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(card).toHaveCSS('border-top-left-radius', '12px')
  })

  test('keeps the new rows from being clicked while the line is readable, and does not animate with reduced motion', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    api.serverLosesResults(incoming.id)
    await openLibraryImport(page, api)
    await expect(page.getByText('No scan results yet')).toBeVisible()
    await pauseClock(page)

    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
    scan.finish([incomingBook])
    await askServerAgain(page)

    await expect(revealLine(page)).toHaveText(
      'Newer scan results from another browser: 1 unmatched file',
    )
    const rows = page.locator('.results-section')
    await expect(rows).toHaveCSS('pointer-events', 'none')
    await expect(rows).toHaveCSS('animation-name', /results-reveal-unveil/)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(rows).toHaveCSS('animation-name', 'none')
    await expect(revealLine(page)).toHaveCSS('animation-name', 'none')
    // The line is still there for the same time, then the rows can be used
    await expect(revealLine(page)).toBeVisible()
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
    await expect(rows).toHaveCSS('pointer-events', 'auto')
  })

  test('goes from the wheel of a scan from elsewhere to the reveal of its results, with no second wheel', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    api.serverLosesResults(incoming.id)
    await openLibraryImport(page, api)
    await expect(page.getByText('No scan results yet')).toBeVisible()
    await pauseClock(page)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    await askServerAgain(page)
    await expect(page.getByTestId('results-reveal-pending-text')).toHaveText(
      'Another browser is scanning Incoming…',
    )

    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
    scan.finish([incomingBook])
    await runUntil(page, revealLine(page))

    await expect(revealLine(page)).toHaveText(
      'Newer scan results from another browser: 1 unmatched file',
    )
    await expect(scanningWheel(page)).toHaveCount(0)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
  })

  // The flash: from "All files are in your library" to a folder with saved results, "No scan results
  // yet" showed between the two while the folder loaded
  test('shows the wheel, not "No scan results yet", while a folder with saved results loads', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
    await openLibraryImport(page, api)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await folderSelect(page).selectOption(String(archive.id))
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await pauseClock(page)

    let releaseSaved!: () => void
    const savedHeld = new Promise<void>((resolve) => (releaseSaved = resolve))
    await page.route('**/api/v1/job-events/queries', async (route) => {
      if (queryOf(route.request()) === 'folderResults') await savedHeld
      await route.fallback()
    })
    await folderSelect(page).selectOption(String(incoming.id))

    await expect(page.getByTestId('results-reveal-pending-text')).toHaveText('Loading Incoming…')
    await expect(page.getByTestId('results-reveal-pending-text')).toBeVisible()
    await expect(page.getByTestId('results-room')).toBeVisible()
    await expect(page.getByText('No scan results yet')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toHaveCount(
      0,
    )
    await expect(page.getByText('Found Book', { exact: true })).toHaveCount(0)

    releaseSaved()

    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await expect(revealLine(page)).toHaveText('1 unmatched file')
    await expect(scanningWheel(page)).toHaveCount(0)
    await expect(page.getByText('No scan results yet')).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
  })

  // A slow server answers the list of jobs while the folder is shown: the page waits for it before it
  // shows the folder's saved results, and what it brings is what the page opened to see (and may be
  // joined by a Scan at once), not news
  test('does not stage a scan from elsewhere that the late job list brings at the open', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook])
    let releaseList!: () => void
    const listHeld = new Promise<void>((resolve) => (releaseList = resolve))
    await api.stubJobEventServer()
    await page.route('**/api/v1/job-events/queries', async (route) => {
      if (queryOf(route.request()) === 'list') await listHeld
      await route.fallback()
    })
    // Not openLibraryImport: it waits for the list, which is held
    await page.goto(`/library-import?rootFolder=${incoming.id}`)
    await api.wait('getRootFolders')
    await pauseClock(page)
    // The other browser's scan started after the saved results were answered, so it dropped them on
    // the server meanwhile: the list that comes late is the first the page hears of it
    await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', { startedElsewhere: true })
    // Every line the wheel has: a staged change would first show the wheel of the load
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { wheelLines: string[] }).wheelLines = seen
      new MutationObserver(() => {
        const line = document.querySelector('[data-testid="results-reveal-pending-text"]')
        // An empty line is the wheel of a load, which says nothing
        const text = line?.textContent?.trim()
        if (text !== undefined && seen.at(-1) !== text) seen.push(text)
      }).observe(document.body, { childList: true, subtree: true, characterData: true })
    })

    releaseList()

    await expect(scanningWheel(page)).toBeVisible()
    expect(
      await page.evaluate(() => (window as unknown as { wheelLines: string[] }).wheelLines),
      // The folder's load, held with the list, then the scan found: no wheel of a staged change between
    ).toEqual(['Loading Incoming…', 'Another browser is scanning Incoming…'])
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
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
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await folderSelect(page).selectOption(String(incoming.id))
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await pauseClock(page)

    const scan = await api.stubLibraryImportScanJob(archive.id, 'archive-elsewhere', {
      startedElsewhere: true,
    })
    scan.fail('The folder could not be read', 'folder-unavailable')
    await askServerAgain(page)
    // Incoming is the folder shown: nothing happens to it
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
    await expect(toast(page)).toHaveCount(0)

    await folderSelect(page).selectOption(String(archive.id))

    await expect(revealLine(page)).toHaveText(
      'A scan from another browser failed: Folder became unavailable',
    )
    await expect(revealLine(page)).toHaveClass(/results-reveal-warning/)
    await expect(scanError(page)).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
  })
})
