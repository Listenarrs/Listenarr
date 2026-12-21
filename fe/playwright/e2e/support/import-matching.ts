import type { Page } from '@playwright/test'
import { expect, importRow, startMatchingButton } from './test.js'
import { folder } from './import-folders.js'

/** The generated title-only samples are seconds long, so choose their full catalogue books manually. */
export async function matchImportFixtureBooks(page: Page) {
  await startMatchingButton(page).click()
  await expect(page.locator('.processing-label')).toHaveCount(0, { timeout: 60_000 })
  await expect(page.locator('.import-row .match-title')).toHaveCount(2)
  for (const [name, asin] of [
    [folder.Tanar!, 'B0C6B525PQ'],
    [folder.Allan!, 'B0096QR7Z0'],
  ] as const) {
    const row = importRow(page, name)
    await expect(row.getByTestId('import-match-confidence')).toContainText('Low confidence')
    await expect(row.locator('input[type="checkbox"]')).not.toBeChecked()
    await row.getByTitle('Search for a match', { exact: true }).click()
    const result = page.getByTestId('import-ranked-candidate').filter({ hasText: asin })
    await expect(result).toHaveCount(1)
    await result.click()
    await page.getByTestId('find-match-confirm').click()
    await expect(row.getByTestId('import-match-confidence')).toContainText('Manual match')
  }
  await expect(page.locator('.import-row .match-title')).toHaveCount(4)
}
