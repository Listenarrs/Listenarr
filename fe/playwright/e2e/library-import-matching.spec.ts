import type { APIResponse, Page } from '@playwright/test'
import {
  expect,
  importButton,
  importRow,
  openLibraryImport,
  scan,
  startMatchingButton,
  test,
} from './support/test.js'
import { folder } from './support/import-folders.js'

const matchTitle = (page: Page, book: string) => importRow(page, book).locator('.match-title')
const rowCheckbox = (page: Page, book: string) =>
  importRow(page, book).locator('input[type="checkbox"]')
const findMatch = (page: Page, book: string) =>
  importRow(page, book).locator('button[title="Search for a match"]').click()
const findMatchResult = (page: Page, title: string) =>
  page.getByTestId('find-match-card').getByTestId('find-match-result').filter({ hasText: title })

/** Holds the app's search requests until `release()`, so a test can act while Start Matching runs. */
async function holdSearches(page: Page) {
  let release!: () => void
  const released = new Promise<void>((resolveRelease) => {
    release = resolveRelease
  })
  await page.route('**/api/v1/search', async (route) => {
    await released
    await route.continue()
  })
  return release
}

test.describe('Library Import matching', () => {
  test('Start Matching trusts tagged ASINs and defers title matches with incompatible audio duration', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await scan(page)
    const looseSearch = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/v1/search') &&
        response.request().method() === 'POST' &&
        response.request().postDataJSON()?.title === 'Pellucidar',
    )
    await startMatchingButton(page).click()
    await expect(startMatchingButton(page)).toHaveCount(0, { timeout: 60_000 })
    await expect(page.locator('.processing-label')).toHaveCount(0, { timeout: 60_000 })

    // By the tagged ASIN.
    await expect(matchTitle(page, folder.Princess)).toHaveText('A Princess of Mars')
    await expect(matchTitle(page, folder.Princess)).toHaveAttribute('title', 'ASIN: B008DFUGCQ')
    await expect(matchTitle(page, folder.Leagues)).toHaveText(
      'Twenty Thousand Leagues Under the Sea',
    )
    // These generated files are seconds long, while the catalogue recordings are hours long.
    for (const book of [folder.Tanar, folder.Allan]) {
      await expect(importRow(page, book).getByTestId('import-match-confidence')).toHaveText(
        /Low confidence/,
      )
      await expect(rowCheckbox(page, book)).not.toBeChecked()
    }
    // The real API returns a related book from the provider fixture. It is still the wrong title:
    // Start Matching must reject it rather than select the first search result (#1237).
    const looseBody = await (await looseSearch).json()
    expect(Array.isArray(looseBody) ? looseBody : looseBody.results).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: 'Tanar of Pellucidar' })]),
    )
    await expect(importRow(page, folder.Pellucidar).locator('.match-status.no-match')).toHaveText(
      /No match found/,
    )
    await expect(rowCheckbox(page, folder.Pellucidar)).toBeDisabled()

    // Matched books are selected; the header box selects or clears all of them.
    for (const book of [folder.Princess, folder.Leagues]) {
      await expect(rowCheckbox(page, book)).toBeChecked()
    }
    await expect(page.locator('.selected-label')).toHaveText('2 selected')
    const selectAll = page.locator('thead input[type="checkbox"]')
    await expect(selectAll).toBeChecked()
    await selectAll.uncheck()
    await expect(page.locator('.selected-label')).toHaveCount(0)
    await expect(page.locator('.footer-right button')).toBeDisabled()
    await rowCheckbox(page, folder.Princess).check()
    await expect(selectAll).toHaveJSProperty('indeterminate', true)
    await selectAll.check()
    await expect(page.locator('.selected-label')).toHaveText('2 selected')
    await expect(page.locator('.footer-right button')).toHaveText('Import 2 Books')

    // Clearing a match unselects its book.
    await importRow(page, folder.Princess).locator('button[title="Clear match"]').click()
    await expect(importRow(page, folder.Princess).locator('.match-status.no-match')).toBeVisible()
    await expect(page.locator('.footer-right button')).toHaveText('Import 1 Book')

    // The matches and selections stay while the app shows another page, and after a reload; nothing is
    // left to match.
    await page.locator('a[href="/wanted"]').first().click()
    await expect(page).toHaveURL(/\/wanted$/)
    await page.locator('a[href="/library-import"]').first().click()
    await expect(matchTitle(page, folder.Leagues)).toHaveText(
      'Twenty Thousand Leagues Under the Sea',
    )
    await expect(page.locator('.footer-right button')).toHaveText('Import 1 Book')
    await page.reload()
    await expect(matchTitle(page, folder.Leagues)).toHaveText(
      'Twenty Thousand Leagues Under the Sea',
    )
    await expect(importRow(page, folder.Princess).locator('.match-status.no-match')).toBeVisible()
    await expect(page.locator('.footer-right button')).toHaveText('Import 1 Book')
    await expect(startMatchingButton(page)).toHaveCount(0)
  })

  test('Cancel stops Start Matching after the search in flight, and Start Matching resumes it', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await scan(page)
    const release = await holdSearches(page)

    await startMatchingButton(page).click()
    await expect(page.locator('.processing-label')).toHaveText(/Processing 0 \/ 5\.\.\./)
    await expect(page.locator('.import-row .match-status.searching')).toHaveCount(1)
    await expect(page.locator('.footer-right button')).toBeDisabled()
    await page.locator('.footer-center button', { hasText: 'Cancel' }).click()
    await expect(page.locator('.import-row .match-status.searching')).toHaveCount(0)
    release()
    await expect(startMatchingButton(page)).toBeVisible()
    await expect(page.locator('.import-row .match-status.unsearched')).toHaveCount(4)

    await page.unroute('**/api/v1/search')
    await startMatchingButton(page).click()
    await expect(page.locator('.import-row .match-status.unsearched')).toHaveCount(0, {
      timeout: 60_000,
    })
    await expect(page.locator('.import-row .match-title')).toHaveCount(2)
  })

  test('a search that fails leaves its book unmatched and Start Matching goes on', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await scan(page)
    // The search for Allan Quatermain never reaches the app.
    await page.route('**/api/v1/search', async (route) => {
      if (route.request().postData()?.includes('Allan Quatermain'))
        await route.abort('connectionreset')
      else await route.continue()
    })
    await startMatchingButton(page).click()
    await expect(page.locator('.processing-label')).toHaveCount(0, { timeout: 60_000 })
    await expect(importRow(page, folder.Allan).locator('.match-status.no-match')).toHaveText(
      /No match found/,
    )
    await expect(page.locator('.import-row .match-title')).toHaveCount(2)
  })

  test('back on the page while Start Matching runs, the page shows the folder being matched', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await page.locator('.folder-select').selectOption({ label: 'E2E Second' })
    await scan(page)
    const release = await holdSearches(page)
    await startMatchingButton(page).click()
    await expect(page.locator('.processing-label')).toBeVisible()

    await page.locator('a[href="/wanted"]').first().click()
    await expect(page).toHaveURL(/\/wanted$/)
    await page.locator('a[href="/library-import"]').first().click()
    await expect(page.locator('.folder-select option:checked')).toHaveText('E2E Second')
    await expect(page.locator('.processing-label')).toBeVisible()
    release()
    await expect(matchTitle(page, folder.Tarzan)).toHaveText('Tarzan of the Apes')
  })

  test('Find Match searches what the scan found, and the picked record becomes the match', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await scan(page)

    // A book without tags: its folder name, which finds nothing; a search by title and author does.
    await findMatch(page, folder.Pellucidar)
    const dialog = page.getByTestId('find-match-card')
    await expect(page.getByTestId('match-title')).toHaveValue(folder.Pellucidar)
    await expect(page.getByTestId('match-asin')).toHaveValue('')
    await expect(page.getByTestId('match-region')).toHaveValue('us')
    await expect(page.getByTestId('find-match-confirm')).toBeDisabled()
    await page.getByTestId('match-title').fill('Tanar of Pellucidar')
    await page.getByTestId('match-author').fill('Edgar Rice Burroughs')
    await page.getByTestId('match-search').click()
    await expect(findMatchResult(page, 'Tanar of Pellucidar (Dramatized)')).toBeVisible()
    await findMatchResult(page, 'Tanar of Pellucidar (Dramatized)').click()
    await expect(page.getByTestId('find-match-confirm')).toBeEnabled()
    await page.getByTestId('find-match-confirm').click()
    await expect(dialog).toHaveCount(0)
    await expect(matchTitle(page, folder.Pellucidar)).toHaveText('Tanar of Pellucidar (Dramatized)')
    await expect(importRow(page, folder.Pellucidar).locator('.match-author')).toHaveText(
      'Edgar Rice Burroughs',
    )
    await expect(rowCheckbox(page, folder.Pellucidar)).toBeChecked()

    // A tagged book: its ASIN, searched on its own.
    await findMatch(page, folder.Princess)
    await expect(page.getByTestId('match-asin')).toHaveValue('B008DFUGCQ')
    await expect(page.getByTestId('match-title')).toHaveValue('Barsoom')
    await expect(page.getByTestId('match-author')).toHaveValue('Edgar Rice Burroughs')
    await findMatchResult(page, 'A Princess of Mars').click()
    await page.getByTestId('find-match-confirm').click()
    await expect(matchTitle(page, folder.Princess)).toHaveText('A Princess of Mars')

    // Its current match is tagged as such and can't be confirmed again; Cancel leaves it.
    await findMatch(page, folder.Princess)
    await expect(page.getByTestId('previous-match').getByTestId('find-match-result')).toContainText(
      'A Princess of Mars',
    )
    await expect(findMatchResult(page, 'A Princess of Mars')).toHaveCount(1)
    await expect(page.getByTestId('find-match-current')).toBeVisible()
    await findMatchResult(page, 'A Princess of Mars').click()
    await expect(page.getByTestId('find-match-confirm')).toBeDisabled()
    await page.locator('.cancel-button').click()
    await expect(dialog).toHaveCount(0)
    await expect(matchTitle(page, folder.Princess)).toHaveText('A Princess of Mars')
  })

  test('explicitly reuses the previous match for another import row', async ({ page }) => {
    await openLibraryImport(page)
    await scan(page)
    await findMatch(page, folder.Princess)
    await findMatchResult(page, 'A Princess of Mars').click()
    await page.getByTestId('find-match-confirm').click()

    await findMatch(page, folder.Pellucidar)
    await expect(page.getByTestId('previous-match')).toContainText('A Princess of Mars')
    await page.getByTestId('reuse-match').click()
    await expect(page.getByTestId('find-match-card')).toHaveCount(0)
    await expect(matchTitle(page, folder.Princess)).toHaveText('A Princess of Mars')
    await expect(matchTitle(page, folder.Pellucidar)).toHaveText('A Princess of Mars')
    await expect(rowCheckbox(page, folder.Pellucidar)).toBeChecked()
  })

  test('reuse during a pending search releases import and ignores the late answer', async ({
    page,
    listenarr,
  }) => {
    await openLibraryImport(page)
    await scan(page)
    await findMatch(page, folder.Princess)
    await findMatchResult(page, 'A Princess of Mars').click()
    await page.getByTestId('find-match-confirm').click()

    let release!: () => void
    const released = new Promise<void>((resolveRelease) => {
      release = resolveRelease
    })
    let heldResponse: APIResponse | undefined
    let delivery = Promise.resolve()
    await page.route('**/api/v1/search', (route) => {
      delivery = (async () => {
        const response = await route.fetch()
        heldResponse = response
        await released
        await route.fulfill({ response })
      })()
      return delivery
    })

    try {
      await findMatch(page, folder.Pellucidar)
      await expect.poll(() => heldResponse?.ok()).toBe(true)
      const body = await heldResponse!.json()
      expect(Array.isArray(body) ? body : body.results).toEqual(
        expect.arrayContaining([expect.objectContaining({ title: 'Tanar of Pellucidar' })]),
      )
      await expect(page.getByTestId('find-match-card')).toHaveAttribute(
        'data-match-state',
        'searching',
      )
      await expect(importButton(page)).toBeDisabled()
      await page.getByTestId('reuse-match').click()
      await expect(page.getByTestId('find-match-card')).toHaveCount(0)
      await expect(matchTitle(page, folder.Pellucidar)).toHaveText('A Princess of Mars')
      await expect(rowCheckbox(page, folder.Pellucidar)).toBeChecked()
      // The search is still held: closing the dialog must release the import gate itself.
      await expect(importButton(page)).toBeEnabled()

      release()
      await delivery
      await page.unroute('**/api/v1/search')
      await expect(matchTitle(page, folder.Pellucidar)).toHaveText('A Princess of Mars')
      await expect(matchTitle(page, folder.Pellucidar)).toHaveAttribute('title', 'ASIN: B008DFUGCQ')
      await expect(importButton(page)).toBeEnabled()

      // A real import after the late answer must still attach both rows to the reused book.
      await page.getByRole('combobox', { name: /^On import:/ }).selectOption('hardlink/copy')
      await page.locator('.destination-select').selectOption({ label: '/e2e/library' })
      await importButton(page).click()
      await expect(importRow(page, folder.Pellucidar)).toHaveCount(0, { timeout: 60_000 })
      await expect(importRow(page, folder.Princess)).toHaveCount(0)
      const library = await listenarr.library()
      const reused = library.filter((book) => book.asin === 'B008DFUGCQ')
      expect(reused).toHaveLength(1)
      expect((await listenarr.book(reused[0]!.id)).files).toHaveLength(2)
      expect(library.some((book) => book.asin === 'B0C6B525PQ')).toBe(false)
    } finally {
      release()
    }
  })

  for (const reset of ['folder change', 'rescan', 'page navigation'] as const) {
    test(`clears the previous match after ${reset} without clearing saved row matches`, async ({
      page,
    }) => {
      await openLibraryImport(page)
      await scan(page)
      await findMatch(page, folder.Princess)
      await findMatchResult(page, 'A Princess of Mars').click()
      await page.getByTestId('find-match-confirm').click()
      await findMatch(page, folder.Pellucidar)
      await expect(page.getByTestId('previous-match')).toContainText('A Princess of Mars')
      await expect(page.getByTestId('reuse-match')).toBeEnabled()
      await page.locator('.cancel-button').click()

      if (reset === 'folder change') {
        await page.locator('.folder-select').selectOption({ label: 'E2E Second' })
        await expect(importRow(page, folder.Princess)).toHaveCount(0)
        await page.locator('.folder-select').selectOption({ label: 'E2E Import' })
      } else if (reset === 'rescan') {
        await scan(page)
      } else {
        await page.locator('a[href="/wanted"]').first().click()
        await expect(page).toHaveURL(/\/wanted$/)
        await page.locator('a[href="/library-import"]').first().click()
        await expect(page).toHaveURL(/\/library-import$/)
      }

      await expect(matchTitle(page, folder.Princess)).toHaveText('A Princess of Mars')
      await expect(rowCheckbox(page, folder.Princess)).toBeChecked()
      await findMatch(page, folder.Pellucidar)
      await expect(page.getByTestId('find-match-card')).toBeVisible()
      await expect(page.getByTestId('previous-match')).toHaveCount(0)
      await expect(page.getByTestId('reuse-match')).toHaveCount(0)
      await page.locator('.cancel-button').click()
      await expect(rowCheckbox(page, folder.Pellucidar)).toBeDisabled()
      await expect(matchTitle(page, folder.Princess)).toHaveText('A Princess of Mars')
    })
  }

  test('Find Match marks a record another folder already uses', async ({ page }) => {
    await openLibraryImport(page)
    await scan(page)
    await findMatch(page, folder.Tanar)
    await findMatchResult(page, 'Tanar of Pellucidar')
      .filter({ hasNot: page.getByText('Dramatized') })
      .click()
    await page.getByTestId('find-match-confirm').click()
    await expect(matchTitle(page, folder.Tanar)).toHaveText('Tanar of Pellucidar')

    await findMatch(page, folder.Pellucidar)
    await page.getByTestId('match-title').fill('Tanar of Pellucidar')
    await page.getByTestId('match-author').fill('Edgar Rice Burroughs')
    await page.getByTestId('match-search').click()
    await expect(
      findMatchResult(page, 'Tanar of Pellucidar')
        .filter({ hasNot: page.getByText('Dramatized') })
        .getByTestId('find-match-in-use'),
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('find-match-card')).toHaveCount(0)
  })

  test('Find Match by ASIN: a match by another author is flagged against the author the files name', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await scan(page)
    await findMatch(page, folder.Allan)
    await expect(page.getByTestId('match-title')).toHaveValue('Allan Quatermain')
    await expect(page.getByTestId('match-author')).toHaveValue('H. Rider Haggard')
    await expect(findMatchResult(page, 'Allan Quatermain')).toBeVisible()
    await page.getByTestId('match-asin').fill('B0C6B525PQ')
    await page.getByTestId('match-search').click()
    await findMatchResult(page, 'Tanar of Pellucidar').click()
    await page.getByTestId('find-match-confirm').click()

    const author = importRow(page, folder.Allan).locator('.match-author')
    await expect(author).toHaveText('Edgar Rice Burroughs')
    await expect(author).toHaveClass(/author-mismatch/)
    await expect(author).toHaveAttribute('title', 'Detected: H. Rider Haggard')
  })

  test('Find Match searches the configured region, and says when it has no record for an ASIN', async ({
    page,
    listenarr,
  }) => {
    const settings = await listenarr.get<Record<string, unknown>>('/api/v1/configuration/settings')
    await listenarr.send('POST', '/api/v1/configuration/settings', {
      ...settings,
      defaultSearchRegion: 'fr',
    })
    await openLibraryImport(page)
    await scan(page)

    await findMatch(page, folder.Princess)
    await expect(page.getByTestId('match-region')).toHaveValue('fr')
    await expect(page.getByTestId('match-asin')).toHaveValue('B008DFUGCQ')
    await findMatchResult(page, 'A Princess of Mars').click()
    await page.getByTestId('find-match-confirm').click()
    await expect(matchTitle(page, folder.Princess)).toHaveText('A Princess of Mars')

    // An ASIN Audible doesn't know.
    await findMatch(page, folder.Pellucidar)
    await expect(page.getByTestId('match-region')).toHaveValue('fr')
    await page.getByTestId('match-asin').fill('B0NOTFOUND')
    await page.getByTestId('match-search').click()
    await expect(page.getByText('No record for B0NOTFOUND in Audible France').first()).toBeVisible()
    await expect(page.getByTestId('find-match-confirm')).toBeDisabled()
  })
})
