import type { Page } from '@playwright/test'
import {
  expect,
  libraryImportSearchResultFixture,
  libraryImportUnmatchedFixture,
  rootFolderFixture,
  settingsFixture,
  test,
  type ApiStubs,
} from '../support/test.js'

const rootFolderId = 1

async function openLibraryImport(
  page: Page,
  api: ApiStubs,
  savedItems: ReturnType<typeof libraryImportUnmatchedFixture>[] = [],
) {
  await api.stubLibraryImportSavedResults(rootFolderId, savedItems)
  await page.goto('/library-import')
  await api.wait('getRootFolders')
  await api.wait('getSettings')
  await api.wait('savedLibraryImportResults')
}

const startMatching = (page: Page) =>
  page.locator('.footer-center button', { hasText: 'Start Matching' })

test.describe('Library Import browser behavior (API-stubbed)', () => {
  test('shows manual-search confidence and keeps the chosen score after reload', async ({
    page,
    api,
  }) => {
    await api.stubSearch(
      {
        statusCode: 200,
        body: [
          libraryImportSearchResultFixture({ asin: 'B000000101', runtime: 600 }),
          libraryImportSearchResultFixture({ asin: 'B000000102', runtime: 500 }),
        ],
      },
      'manualConfidence',
    )
    await openLibraryImport(page, api, [libraryImportUnmatchedFixture()])
    await page.getByTitle('Search for a match', { exact: true }).click()
    const results = page.getByTestId('find-match-result')
    await expect(results).toHaveCount(2)
    await expect(results.nth(0).getByTestId('find-match-confidence')).toContainText('100%')
    await expect(results.nth(1).getByTestId('find-match-confidence')).toContainText('30%')
    await results.nth(1).click()
    await page.getByTestId('find-match-confirm').click()
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Manual match: 30%')
    await page.reload()
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Manual match: 30%')
  })

  test('shows missing-duration confidence in manual searches', async ({ page, api }) => {
    await api.stubSearch(
      { statusCode: 200, body: [libraryImportSearchResultFixture()] },
      'manualMissingDuration',
    )
    await openLibraryImport(page, api, [
      libraryImportUnmatchedFixture({ durationSeconds: undefined }),
    ])
    await page.getByTitle('Search for a match', { exact: true }).click()
    const badge = page.getByTestId('find-match-result').getByTestId('find-match-confidence')
    await expect(badge).toContainText('37%')
    await expect(badge).toHaveAttribute('title', /Complete scanned audio duration is unavailable/)
  })

  test.beforeEach(async ({ api }) => {
    await api.stubRootFolders([
      rootFolderFixture({
        id: rootFolderId,
        name: 'Incoming',
        path: '/incoming',
        isDefault: true,
        canScanFilesystem: true,
      }),
    ])
    await api.stubLibrary([])
  })

  test('ranks editions by duration and allows an explicit lower-confidence manual choice', async ({
    page,
    api,
  }) => {
    await api.stubSearch(
      {
        statusCode: 200,
        body: [
          libraryImportSearchResultFixture({
            asin: 'B000000101',
            title: 'Test Book',
            runtime: 540,
          }),
          libraryImportSearchResultFixture({
            asin: 'B000000102',
            title: 'Test Book',
            runtime: 600,
          }),
        ],
      },
      'editionPool',
    )
    await openLibraryImport(page, api, [libraryImportUnmatchedFixture()])
    await startMatching(page).click()
    await expect(page.locator('.import-row .match-title')).toHaveAttribute(
      'title',
      'ASIN: B000000102',
    )
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Match confidence: 100%')
    await page.getByTestId('import-match-confidence').click()
    const suggestions = page.getByTestId('import-ranked-candidate')
    await expect(suggestions).toHaveCount(2)
    await expect(suggestions.nth(0)).toContainText('B000000102')
    await expect(suggestions.nth(1)).toContainText('30%')
    await suggestions.nth(1).click()
    await page.getByTestId('find-match-confirm').click()
    await expect(page.locator('.import-row .match-title')).toHaveAttribute(
      'title',
      'ASIN: B000000101',
    )
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Manual match: 30%')
    await expect(page.locator('.import-row input[type="checkbox"]')).toBeChecked()
  })

  test('leaves equally plausible editions unselected and offers ranked manual suggestions', async ({
    page,
    api,
  }) => {
    await api.stubSearch(
      {
        statusCode: 200,
        body: [
          libraryImportSearchResultFixture({ asin: 'B000000101' }),
          libraryImportSearchResultFixture({ asin: 'B000000102' }),
        ],
      },
      'ambiguousEditions',
    )
    await openLibraryImport(page, api, [libraryImportUnmatchedFixture()])
    await startMatching(page).click()
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Similar editions: 100%')
    await expect(page.locator('.import-row input[type="checkbox"]')).not.toBeChecked()
    await page.getByTestId('import-match-confidence').click()
    await expect(page.getByTestId('import-ranked-candidate')).toHaveCount(2)
    await page.getByTestId('import-ranked-candidate').nth(1).click()
    await page.getByTestId('find-match-confirm').click()
    await expect(page.locator('.import-row .match-title')).toHaveAttribute(
      'title',
      'ASIN: B000000102',
    )
  })

  test('keeps a missing complete duration low-confidence rather than renormalizing the score', async ({
    page,
    api,
  }) => {
    await api.stubSearch(
      { statusCode: 200, body: [libraryImportSearchResultFixture()] },
      'missingDuration',
    )
    await openLibraryImport(page, api, [
      libraryImportUnmatchedFixture({ durationSeconds: undefined }),
    ])
    await startMatching(page).click()
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Low confidence: 37%')
    await expect(page.locator('.import-row input[type="checkbox"]')).not.toBeChecked()
    await expect(page.getByTestId('import-match-confidence')).toHaveAttribute(
      'title',
      /duration is unavailable/,
    )
  })

  test('uses every scanned narrator to distinguish equally timed editions', async ({
    page,
    api,
  }) => {
    await api.stubSearch(
      {
        statusCode: 200,
        body: [
          libraryImportSearchResultFixture({
            asin: 'B000000101',
            narrators: [{ name: 'Stephen Fry' }],
          }),
          libraryImportSearchResultFixture({
            asin: 'B000000102',
            narrators: [{ name: 'Stephen Fry' }, { name: 'Jim Dale' }],
          }),
        ],
      },
      'narratedEditions',
    )
    await openLibraryImport(page, api, [
      libraryImportUnmatchedFixture({
        narrator: 'Stephen Fry',
        narrators: ['Stephen Fry', 'Jim Dale'],
      }),
    ])
    await startMatching(page).click()
    await expect(page.locator('.import-row .match-title')).toHaveAttribute(
      'title',
      'ASIN: B000000102',
    )
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Match confidence: 100%')
  })

  test('does not select a matching work with an incompatible runtime', async ({ page, api }) => {
    await api.stubSearch(
      { statusCode: 200, body: [libraryImportSearchResultFixture({ runtime: 300 })] },
      'wrongDuration',
    )
    await openLibraryImport(page, api, [libraryImportUnmatchedFixture()])
    await startMatching(page).click()
    await expect(page.getByTestId('import-match-confidence')).toHaveText('Low confidence: 30%')
    await expect(page.locator('.import-row input[type="checkbox"]')).not.toBeChecked()
  })

  for (const [title, author, candidateTitle, candidateAuthors, selected] of [
    ['Jack & Jill', 'James Patterson', 'Jack and Jill', ['James Patterson'], true],
    ['Mistborn', 'Sanderson, Brandon', 'Mistborn', ['Brandon Sanderson'], true],
    ['Mistborn', 'Sanderson, Brandon', 'Mistborn', ['Brian Sanderson'], false],
    [
      'Good Omens',
      'Pratchett, Terry; Gaiman, Neil',
      'Good Omens',
      ['Terry Pratchett', 'Neil Gaiman'],
      true,
    ],
  ] as const) {
    test(`normalizes ${title} by ${author} against ${candidateAuthors.join(', ')} (${selected})`, async ({
      page,
      api,
    }) => {
      await api.stubSearch(
        {
          statusCode: 200,
          body: [
            libraryImportSearchResultFixture({
              title: candidateTitle,
              authors: candidateAuthors.map((name) => ({ name })),
            }),
          ],
        },
        'normalizedMatch',
      )
      await openLibraryImport(page, api, [libraryImportUnmatchedFixture({ title, author })])
      await startMatching(page).click()
      await api.wait('normalizedMatch')
      if (selected) {
        await expect(page.locator('.import-row input[type="checkbox"]')).toBeChecked()
        await expect(page.locator('.import-row .match-author')).not.toHaveClass(/author-mismatch/)
      } else {
        await expect(page.locator('.import-row .match-status.no-match')).toBeVisible()
        await expect(page.locator('.import-row input[type="checkbox"]')).not.toBeChecked()
      }
    })
  }

  for (const author of ['Peter James', 'Stephen Puleston', '']) {
    test(`verifies an authorless same-title candidate against full metadata author ${author || '(missing)'}`, async ({
      page,
      api,
    }) => {
      const candidate = libraryImportSearchResultFixture({
        asin: 'B0FMGSFNZG',
        title: 'Looking Good Dead',
        authors: [],
      })
      await api.stubSearch({ statusCode: 200, body: [candidate] }, 'authorlessSearch')
      await api.stubMetadata(
        {
          statusCode: 200,
          body: {
            metadata: {
              asin: candidate.asin,
              title: candidate.title,
              authors: author ? [{ name: author }] : [],
            },
          },
        },
        'verifyAuthor',
      )
      await openLibraryImport(page, api, [
        libraryImportUnmatchedFixture({ title: candidate.title, author: 'Peter James' }),
      ])
      await startMatching(page).click()
      expect((await api.wait('verifyAuthor')).request.url).toContain(
        '/metadata/B0FMGSFNZG?region=us',
      )
      const checkbox = page.locator('.import-row input[type="checkbox"]')
      if (author === 'Peter James') {
        await expect(checkbox).toBeChecked()
        await expect(page.locator('.import-row .match-title')).toHaveAttribute(
          'title',
          'ASIN: B0FMGSFNZG',
        )
      } else {
        await expect(page.locator('.import-row .match-status.no-match')).toBeVisible()
        await expect(checkbox).not.toBeChecked()
      }
    })
  }

  for (const [title, author, wrongTitle, wrongAuthor] of [
    ['A Storm of Swords', 'George R.R. Martin', 'American Film', 'American Film Institute'],
    ['The Hunger Games', 'Suzanne Collins', 'Fiction 100', ''],
    ['Looking Good Dead', 'Peter James', 'Adventures of Huckleberry Finn', 'Mark Twain'],
    ['The Overlook', 'Michael Connelly', 'Title I overlook', 'Some Educator'],
    ['Slow Horses', 'Mick Herron', 'Slough House', 'Mick Herron'],
  ] as const) {
    test(`leaves ${title} unselected when the search returns ${wrongTitle}`, async ({
      page,
      api,
    }) => {
      await api.stubSearch(
        () => ({
          statusCode: 200,
          body: [
            libraryImportSearchResultFixture({
              title: wrongTitle,
              authors: wrongAuthor ? [{ name: wrongAuthor }] : [],
            }),
          ],
        }),
        'unrelatedSearch',
      )
      await openLibraryImport(page, api, [libraryImportUnmatchedFixture({ title, author })])
      await startMatching(page).click()
      await api.wait('unrelatedSearch')
      await expect(page.locator('.import-row .match-status.no-match')).toHaveText(/No match found/)
      await expect(page.locator('.import-row input[type="checkbox"]')).toBeDisabled()
      await expect(page.locator('.import-row input[type="checkbox"]')).not.toBeChecked()
      await expect(page.locator('.footer-right button')).toBeDisabled()
      await page.locator('button[title="Search for a match"]').click()
      await expect(page.getByTestId('find-match-card')).toBeVisible()
    })
  }

  test('scans unmatched rows, searches each in turn, and continues after a failed search', async ({
    page,
    api,
  }) => {
    const firstItem = libraryImportUnmatchedFixture({
      fullPath: '/incoming/Author One/First Book/First Book.m4b',
      relativePath: 'Author One/First Book',
      bookFolder: '/incoming/Author One/First Book',
      title: 'First Book',
      author: 'Author One',
    })
    const secondItem = libraryImportUnmatchedFixture({
      fullPath: '/incoming/Author Two/Second Book/Second Book.m4b',
      relativePath: 'Author Two/Second Book',
      bookFolder: '/incoming/Author Two/Second Book',
      title: 'Second Book',
      author: 'Author Two',
    })
    await openLibraryImport(page, api)
    await api.stubLibraryImportScan(rootFolderId, [firstItem, secondItem])

    await page.locator('button', { hasText: 'Scan' }).first().click()
    await api.wait('startLibraryImportScan')
    await api.wait('getLibraryImportScanResults')
    await expect(page.locator('.import-row')).toHaveCount(2)
    await expect(page.locator('.import-row', { hasText: 'First Book' })).toBeVisible()
    await expect(page.locator('.import-row', { hasText: 'Second Book' })).toBeVisible()

    const selectedMatch = libraryImportSearchResultFixture({
      asin: 'B000000002',
      id: 'B000000002',
      title: 'Second Book',
      authors: [{ name: 'Author Two' }],
    })
    const otherAuthorResult = libraryImportSearchResultFixture({
      asin: 'B000000003',
      id: 'B000000003',
      title: 'Wrong Author Edition',
      authors: [{ name: 'Another Author' }],
    })
    let searchCount = 0
    await api.stubSearch(() => {
      searchCount += 1
      if (searchCount === 1) {
        return { statusCode: 500, body: { message: 'Search unavailable' } }
      }
      return { statusCode: 200, body: [otherAuthorResult, selectedMatch] }
    }, 'libraryImportSearch')

    await startMatching(page).click()
    expect((await api.wait('libraryImportSearch')).request.body).toEqual({
      mode: 'Advanced',
      title: 'First Book',
      author: 'Author One',
      region: 'us',
      cap: 5,
    })
    expect((await api.wait('libraryImportSearch')).request.body).toEqual({
      mode: 'Advanced',
      title: 'Second Book',
      author: 'Author Two',
      region: 'us',
      cap: 5,
    })

    await expect(page.locator('.import-row').nth(0)).toContainText('No match found')
    await expect(page.locator('.import-row', { hasText: 'Second Book' })).toContainText(
      'Second Book',
    )
    await expect(page.locator('.import-row').nth(1).locator('input[type="checkbox"]')).toBeChecked()
    await expect(
      page.locator('.import-row').nth(0).locator('input[type="checkbox"]'),
    ).toBeDisabled()
  })

  test('matches a combined scanned author tag against separate catalogue coauthors', async ({
    page,
    api,
  }) => {
    const author = 'Terry Pratchett, Neil Gaiman'
    await api.stubSearch(
      () => ({
        statusCode: 200,
        body: [
          libraryImportSearchResultFixture({
            asin: 'B000000011',
            title: 'Good Omens',
            authors: [{ name: 'Terry Pratchett' }, { name: 'Jane Writer' }],
          }),
          libraryImportSearchResultFixture({
            asin: 'B000000012',
            title: 'Good Omens',
            authors: [{ name: 'Terry Pratchett' }, { name: 'Neil Gaiman' }],
          }),
        ],
      }),
      'coauthorSearch',
    )
    await openLibraryImport(page, api, [
      libraryImportUnmatchedFixture({ title: 'Good Omens', author }),
    ])
    await startMatching(page).click()
    expect((await api.wait('coauthorSearch')).request.body).toEqual(
      expect.objectContaining({ title: 'Good Omens', author }),
    )
    await expect(page.locator('.import-row .match-title')).toHaveAttribute(
      'title',
      'ASIN: B000000012',
    )
    await expect(page.locator('.import-row input[type="checkbox"]')).toBeChecked()
  })

  test('restores selected matches after reloading the page', async ({ page, api }) => {
    const item = libraryImportUnmatchedFixture({
      fullPath: '/incoming/Author/Reload Book/Reload Book.m4b',
      relativePath: 'Author/Reload Book',
      bookFolder: '/incoming/Author/Reload Book',
      title: 'Reload Book',
      author: 'Author',
    })
    const match = libraryImportSearchResultFixture({
      asin: 'B000000010',
      id: 'B000000010',
      title: 'Reload Book',
      authors: [{ name: 'Author' }],
    })
    await api.stubSearch(() => ({ statusCode: 200, body: [match] }), 'libraryImportSearch')
    await openLibraryImport(page, api, [item])

    await startMatching(page).click()
    await api.wait('libraryImportSearch')
    await expect(page.locator('.import-row .match-title')).toHaveText('Reload Book')
    await expect(page.locator('.import-row input[type="checkbox"]')).toBeChecked()

    await page.reload()
    await api.wait('getRootFolders')
    await api.wait('getSettings')
    await api.wait('savedLibraryImportResults')
    await expect(page.locator('.import-row .match-title')).toHaveText('Reload Book')
    await expect(page.locator('.import-row input[type="checkbox"]')).toBeChecked()
    await expect(startMatching(page)).toHaveCount(0)
  })

  test('stops queued searches until Start Matching is explicitly restarted', async ({
    page,
    api,
  }) => {
    const items = ['First', 'Second', 'Third'].map((title, index) =>
      libraryImportUnmatchedFixture({
        fullPath: `/incoming/Author ${index + 1}/${title} Book/${title} Book.m4b`,
        relativePath: `Author ${index + 1}/${title} Book`,
        bookFolder: `/incoming/Author ${index + 1}/${title} Book`,
        title: `${title} Book`,
        author: `Author ${index + 1}`,
      }),
    )
    let searchCount = 0
    await api.stubSearch(() => {
      searchCount += 1
      const item = items[searchCount - 1]!
      return {
        statusCode: 200,
        body: [
          libraryImportSearchResultFixture({
            title: item.title!,
            authors: [{ name: item.author! }],
          }),
        ],
        ...(searchCount === 1 ? { delay: 800 } : {}),
      }
    }, 'libraryImportSearch')
    await openLibraryImport(page, api, items)

    await startMatching(page).click()
    await page.locator('.footer-center').locator('button', { hasText: 'Cancel' }).click()
    await api.wait('libraryImportSearch')
    await expect(page.locator('.import-row .match-status.unsearched')).toHaveCount(2)
    await expect.poll(() => searchCount).toBe(1)

    await startMatching(page).click()
    await api.wait('libraryImportSearch')
    await api.wait('libraryImportSearch')
    await expect.poll(() => searchCount).toBe(3)
    await expect(page.locator('.import-row .match-title')).toHaveCount(3)
    await expect(page.locator('.import-row .match-title', { hasText: 'Third Book' })).toBeVisible()
  })

  test('uses scanned tags and the configured region for Find Match, then applies the picked result', async ({
    page,
    api,
  }) => {
    const item = libraryImportUnmatchedFixture({
      fullPath: '/incoming/Scanned Author/Scanned Folder/Scanned Title.m4b',
      relativePath: 'Scanned Author/Scanned Folder',
      bookFolder: '/incoming/Scanned Author/Scanned Folder',
      title: 'Scanned Title',
      author: 'Scanned Author',
      asin: 'B000000101',
    })
    const match = libraryImportSearchResultFixture({
      asin: 'B000000101',
      id: 'B000000101',
      title: 'Selected Audible Title',
      authors: [{ name: 'Selected Author' }],
    })
    await api.stubMetadata(
      {
        statusCode: 200,
        body: {
          metadata: {
            asin: match.asin,
            title: match.title,
            authors: match.authors,
          },
        },
      },
      'findMatchAsinMetadata',
    )
    await openLibraryImport(page, api, [item])

    await page.locator('.import-row').locator('button[title="Search for a match"]').click()
    await expect(page.locator('[data-testid="match-title"]')).toHaveValue('Scanned Title')
    await expect(page.locator('[data-testid="match-author"]')).toHaveValue('Scanned Author')
    await expect(page.locator('[data-testid="match-asin"]')).toHaveValue('B000000101')
    await expect(page.locator('[data-testid="match-region"]')).toHaveValue('us')
    expect((await api.wait('findMatchAsinMetadata')).request.url).toContain(
      '/metadata/B000000101?region=us',
    )
    await page
      .locator('[data-testid="find-match-result"]', { hasText: 'Selected Audible Title' })
      .click()
    const confirm = page.locator('[data-testid="find-match-confirm"]')
    await expect(confirm).toBeEnabled()
    await confirm.click()

    await expect(page.locator('.import-row', { hasText: 'Selected Audible Title' })).toBeVisible()
    await expect(page.locator('.import-row input[type="checkbox"]')).toBeChecked()
  })

  test('keeps scan tags ready when the scanned ASIN has no record in the configured region', async ({
    page,
    api,
  }) => {
    const item = libraryImportUnmatchedFixture({
      fullPath: '/incoming/Scanned Author/Scanned Folder/Scanned Title.m4b',
      relativePath: 'Scanned Author/Scanned Folder',
      bookFolder: '/incoming/Scanned Author/Scanned Folder',
      title: 'Scanned Title',
      author: 'Scanned Author',
      asin: 'B000000101',
    })
    await api.stubSettings(settingsFixture({ defaultSearchRegion: 'fr' }))
    await api.stubMetadata(
      { statusCode: 404, body: { message: 'No record for ASIN' } },
      'missingFrenchAsin',
    )
    await openLibraryImport(page, api, [item])

    await page.locator('.import-row').locator('button[title="Search for a match"]').click()
    await expect(page.locator('[data-testid="match-title"]')).toHaveValue('Scanned Title')
    await expect(page.locator('[data-testid="match-author"]')).toHaveValue('Scanned Author')
    await expect(page.locator('[data-testid="match-asin"]')).toHaveValue('B000000101')
    await expect(page.locator('[data-testid="match-region"]')).toHaveValue('fr')
    expect((await api.wait('missingFrenchAsin')).request.url).toContain('?region=fr')
    await expect(page.getByText('No record for B000000101 in Audible France').first()).toBeVisible()
  })
})
