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
import { expect, libraryImportUnmatchedFixture, rootFolderFixture, test } from '../support/test.js'

test.describe('Library Import footer choices (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await api.stubRootFolders([
      rootFolderFixture({
        id: 1,
        name: 'Incoming',
        path: '/incoming',
        isDefault: true,
        canScanFilesystem: true,
      }),
      rootFolderFixture({ id: 2, name: 'Library', path: '/library', canScanFilesystem: true }),
    ])
    await api.stubLibrary([])
    await api.stubQualityProfiles([
      { id: 1, name: 'Standard', isDefault: true },
      { id: 2, name: 'Lossless', isDefault: false },
    ])
    await api.stubLibraryImportSavedResults(1, [libraryImportUnmatchedFixture()])
  })

  test('keeps On import and its destination folder after going to another page and back', async ({
    page,
    api,
  }) => {
    await page.goto('/library-import')
    await api.wait('savedLibraryImportResults')
    const action = page
      .locator('.import-footer select')
      .filter({ has: page.locator('option[value="move"]') })
    const destination = page.locator('.import-footer .destination-select')
    await expect(action).toHaveValue('none')

    await action.selectOption('move')
    await destination.selectOption('2')

    await page.locator('a.nav-item', { hasText: 'Audiobooks' }).click()
    await expect(page).toHaveURL(/\/audiobooks/)
    await expect(action).toHaveCount(0)
    await page.locator('a.nav-item', { hasText: 'Library Import' }).click()
    await expect(page).toHaveURL(/\/library-import/)

    await expect(action).toHaveValue('move')
    await expect(destination).toHaveValue('2')
  })

  test('keeps the quality profile for new books after going to another page and back', async ({
    page,
    api,
  }) => {
    await page.goto('/library-import')
    await api.wait('savedLibraryImportResults')
    const profile = page
      .locator('.import-footer select')
      .filter({ has: page.locator('option', { hasText: 'Lossless' }) })
    await expect(profile).toHaveValue('1')

    await profile.selectOption('2')

    await page.locator('a.nav-item', { hasText: 'Audiobooks' }).click()
    await expect(page).toHaveURL(/\/audiobooks/)
    await expect(profile).toHaveCount(0)
    await page.locator('a.nav-item', { hasText: 'Library Import' }).click()
    await expect(page).toHaveURL(/\/library-import/)

    await expect(profile).toHaveValue('2')
  })

  test('keeps Monitor after going to another page and back', async ({ page, api }) => {
    await page.goto('/library-import')
    await api.wait('savedLibraryImportResults')
    const monitor = page
      .locator('.import-footer select')
      .filter({ has: page.locator('option[value="all"]') })
    await expect(monitor).toHaveValue('all')

    await monitor.selectOption('none')

    await page.locator('a.nav-item', { hasText: 'Audiobooks' }).click()
    await expect(page).toHaveURL(/\/audiobooks/)
    await expect(monitor).toHaveCount(0)
    await page.locator('a.nav-item', { hasText: 'Library Import' }).click()
    await expect(page).toHaveURL(/\/library-import/)

    await expect(monitor).toHaveValue('none')
  })
})
