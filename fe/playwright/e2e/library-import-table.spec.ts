import { cp, mkdir } from 'node:fs/promises'
import { hostPath } from '../support/docker-stack.js'
import { expect, importRow, openLibraryImport, rowFolders, scan, test } from './support/test.js'
import { folder, importBook } from './support/import-folders.js'
import { matchImportFixtureBooks } from './support/import-matching.js'

const header = (page: import('@playwright/test').Page, name: string) =>
  page.locator('.import-table thead th', { hasText: name })

test.describe('Library Import table', () => {
  test('sorts the books by each column, both ways', async ({ page }) => {
    await openLibraryImport(page)
    await scan(page, ['done'])
    await matchImportFixtureBooks(page)
    await expect(page.locator('.summary-text')).toHaveText('Sorted by Book (ascending)')
    await expect(header(page, 'Book')).toHaveAttribute('aria-sort', 'ascending')

    await header(page, 'Book').locator('.sort-button').click()
    await expect(header(page, 'Book')).toHaveAttribute('aria-sort', 'descending')
    // By the title the scan read.
    await expect
      .poll(() => rowFolders(page))
      .toEqual([
        folder.Tanar,
        folder.Pellucidar,
        folder.Leagues, // Captain Nemo
        folder.Princess, // Barsoom
        folder.Allan,
      ])

    await header(page, 'Path').locator('.sort-button').click()
    await expect(page.locator('.summary-text')).toHaveText('Sorted by Path (ascending)')
    await expect(header(page, 'Book')).toHaveAttribute('aria-sort', 'none')
    await expect
      .poll(() => rowFolders(page))
      .toEqual([
        folder.Princess, // Edgar Rice Burroughs/
        folder.Pellucidar,
        folder.Tanar,
        folder.Allan, // H. Rider Haggard/
        folder.Leagues, // Jules Verne/
      ])

    // Format, then the number of files.
    await header(page, 'Format').locator('.sort-button').click()
    await header(page, 'Format').locator('.sort-button').click()
    await expect(page.locator('.summary-text')).toHaveText('Sorted by Format (descending)')
    await expect.poll(async () => (await rowFolders(page))[0]).toBe(folder.Allan)

    // By match title; the unmatched book last.
    await header(page, 'Match').locator('.sort-button').click()
    await expect
      .poll(() => rowFolders(page))
      .toEqual([folder.Princess, folder.Allan, folder.Tanar, folder.Leagues, folder.Pellucidar])
    await header(page, 'Match').locator('.sort-button').click()
    await expect.poll(async () => (await rowFolders(page)).at(-1)).toBe(folder.Princess)
  })

  test('on a narrow screen, the sort is chosen from lists', async ({ page }) => {
    await page.setViewportSize({ width: 600, height: 900 })
    await openLibraryImport(page)
    await scan(page, ['done'])
    const [sort, order] = [
      page.locator('.mobile-sort-control select').nth(0),
      page.locator('.mobile-sort-control select').nth(1),
    ]
    await expect(sort).toBeVisible()
    await sort.selectOption('path')
    await order.selectOption('desc')
    await expect(page.locator('.summary-text')).toHaveText('Sorted by Path (descending)')
    await expect.poll(async () => (await rowFolders(page))[0]).toBe(folder.Leagues)

    // Columns can't be resized there: the header row carrying the resize handles is hidden on a narrow
    // screen, so there is no edge to drag.
    await expect(page.locator('.import-table thead')).toBeHidden()
    await expect(header(page, 'Book')).toBeHidden()
    for (const handle of await page.locator('.resize-handle').all()) {
      await expect(handle).toBeHidden()
    }
  })

  test('columns resize by dragging their edge, within limits, and keep their width', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await scan(page, ['done'])
    const bookColumn = page.locator('.import-table col').nth(1)
    await expect(bookColumn).toHaveAttribute('style', /width: 260px/)

    const handle = header(page, 'Book').locator('.resize-handle')
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await expect(handle).toHaveClass(/active/)
    await page.mouse.move(box.x + 100, box.y + box.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect(handle).not.toHaveClass(/active/)
    await expect(bookColumn).toHaveAttribute('style', /width: 3[45]\dpx/)
    const resized = await bookColumn.getAttribute('style')

    // Not narrower than its minimum.
    const formatHandle = header(page, 'Format').locator('.resize-handle')
    const formatBox = (await formatHandle.boundingBox())!
    await page.mouse.move(formatBox.x + formatBox.width / 2, formatBox.y + formatBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(formatBox.x - 400, formatBox.y + formatBox.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect(page.locator('.import-table col').nth(3)).toHaveAttribute('style', /width: 96px/)

    await page.reload()
    await expect(bookColumn).toHaveAttribute('style', resized!)
    await expect(page.locator('.import-table col').nth(3)).toHaveAttribute('style', /width: 96px/)

    // Saved widths that don't parse are ignored; out-of-range ones are brought back within limits.
    await page.evaluate(() =>
      localStorage.setItem('listenarr.libraryImport.columnWidths.v1', '{not json'),
    )
    await page.reload()
    await expect(bookColumn).toHaveAttribute('style', /width: 260px/)
    await page.evaluate(() =>
      localStorage.setItem(
        'listenarr.libraryImport.columnWidths.v1',
        JSON.stringify({ folder: 5000, path: 'wide', format: 10 }),
      ),
    )
    await page.reload()
    await expect(bookColumn).toHaveAttribute('style', /width: 960px/)
    await expect(page.locator('.import-table col').nth(2)).toHaveAttribute('style', /width: 380px/)
    await expect(page.locator('.import-table col').nth(3)).toHaveAttribute('style', /width: 96px/)
  })

  test('Choose another folder adds a root folder and shows it', async ({ page, listenarr }) => {
    await mkdir(hostPath('/e2e/extra'), { recursive: true })
    await cp(hostPath('/e2e/second'), hostPath('/e2e/extra'), {
      recursive: true,
    })
    await openLibraryImport(page)
    const folderCount = (await listenarr.rootFolders()).length
    await expect(page.locator('.folder-select option')).toHaveCount(folderCount)

    // Closing the dialog changes nothing.
    await page.locator('.scan-controls button', { hasText: 'Choose another folder...' }).click()
    await expect(page.getByRole('heading', { name: 'Add Root Folder' })).toBeVisible()
    // Exactly: Cancel Scan sits next to the Scan button
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Add Root Folder' })).toHaveCount(0)
    await expect(page.locator('.folder-select option')).toHaveCount(folderCount)

    await page.locator('.scan-controls button', { hasText: 'Choose another folder...' }).click()
    await page.getByPlaceholder('Enter a name for this root folder').fill('E2E Extra')
    await page.locator('#root-path').fill('/e2e/extra')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('heading', { name: 'Add Root Folder' })).toHaveCount(0)
    await expect(page.locator('.folder-select option')).toHaveCount(folderCount + 1)
    await expect(page.locator('.folder-select option:checked')).toHaveText('E2E Extra')
    expect((await listenarr.rootFolders()).map((folder) => folder.name)).toContain('E2E Extra')

    await scan(page, ['done'])
    await expect.poll(() => rowFolders(page)).toEqual([folder.Tarzan])
    await expect(importRow(page, folder.Tarzan).locator('.file-path')).toHaveText(
      `/e2e/extra/${importBook('Tarzan').path}/${importBook('Tarzan').fileNames[0]}`,
    )
  })
})
