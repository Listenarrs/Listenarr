import {
  audiobookFixture,
  expect,
  libraryImportUnmatchedFixture,
  rootFolderFixture,
  settingsFixture,
  test,
} from '../support/test.js'

// A search result with no ASIN (Open Library) selected for an import-library book, and imported
test.describe('Review scenarios of Library Import (API-stubbed)', () => {
  test('R08: selects and imports a search result without an ASIN', async ({ page, api }) => {
    const rootFolderId = 1
    const importedAudiobookId = 408
    const basePath = '/library/Nobody Known/Unpublished Notes 1987'
    const importItem = libraryImportUnmatchedFixture({
      fullPath: '/incoming/Author/Unpublished Notes 1987/01.m4b',
      sourceFiles: ['/incoming/Author/Unpublished Notes 1987/01.m4b'],
      relativePath: 'Author/Unpublished Notes 1987',
      bookFolder: '/incoming/Author/Unpublished Notes 1987',
      title: 'Unpublished Notes 1987',
      author: 'Nobody Known',
    })
    const openLibraryResult = {
      id: 'openlibrary:OL12345W',
      title: 'Unpublished Notes 1987',
      authors: [{ name: 'Nobody Known' }],
      region: 'us',
    }

    await api.stubRootFolders([
      rootFolderFixture({
        id: rootFolderId,
        name: 'Library',
        path: '/library',
        isDefault: true,
        canScanFilesystem: true,
      }),
    ])
    await api.stubSettings(settingsFixture({ outputPath: '/library', defaultSearchRegion: 'us' }))
    await api.stubLibrary([])
    await api.stubLibraryImportSavedResults(rootFolderId, [importItem])
    await api.stubSearch(
      () => ({ statusCode: 200, body: [openLibraryResult] }),
      'libraryImportSearch',
    )
    await api.stubAddLibrary(
      audiobookFixture({
        id: importedAudiobookId,
        title: openLibraryResult.title,
        authors: ['Nobody Known'],
        basePath,
      }),
    )
    await api.stubManualImport({ importedCount: 1, totalCount: 1, results: [{ success: true }] })

    await page.goto('/library-import')
    await api.wait('getRootFolders')
    await api.wait('getSettings')
    await api.wait('savedLibraryImportResults')
    await page.locator('.import-row').locator('button[title="Search for a match"]').click()
    await api.wait('libraryImportSearch')

    const result = page.locator('[data-testid="find-match-result"]', {
      hasText: openLibraryResult.title,
    })
    await expect(result.locator('.result-asin')).toHaveCount(0)
    await result.click()
    const confirm = page.locator('[data-testid="find-match-confirm"]')
    await expect(confirm).toBeEnabled()
    await confirm.click()
    await expect(page.locator('.import-row', { hasText: openLibraryResult.title })).toBeVisible()
    await expect(page.locator('.import-row input[type="checkbox"]')).toBeChecked()

    await page.locator('.import-footer select').nth(1).selectOption('move')
    await page.locator('.footer-right button', { hasText: 'Import 1 Book' }).click()

    const { request: addRequest } = await api.wait('addAudiobookToLibrary')
    expect(addRequest.body.searchResult).toMatchObject({
      id: openLibraryResult.id,
      title: openLibraryResult.title,
    })
    expect(addRequest.body.searchResult).not.toHaveProperty('asin')
    const { request: importRequest } = await api.wait('importManualFiles')
    expect(importRequest.body.items).toEqual([
      {
        fullPath: importItem.fullPath,
        matchedAudiobookId: importedAudiobookId,
        expectedBasePath: basePath,
      },
    ])
    await expect(page.getByText('Import complete').first()).toBeVisible()
  })
})
