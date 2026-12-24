import { rm } from 'node:fs/promises'
import { createUnreadableImportFixture, hostPath } from '../support/docker-stack.js'
import {
  expect,
  importRow,
  openLibraryImport,
  rowFolders,
  scan,
  scanButton,
  test,
} from './support/test.js'
import { folder, importBook } from './support/import-folders.js'

// The book folders of the E2E Import root folder (tests/Fixtures/Audiobooks/import-folders.json), in
// the table's default order: by the title the scan read (the album tag), then by path.
const importBooks = [
  folder.Allan,
  folder.Princess, // Barsoom
  folder.Leagues, // Captain Nemo
  folder.Pellucidar, // no tags: its folder
  folder.Tanar,
]

test.describe('Library Import scan', () => {
  test('scans the default root folder and lists every unmatched book, saved for the next visit', async ({
    page,
  }) => {
    await openLibraryImport(page)
    await expect(page.locator('.folder-select')).toHaveValue(/\d+/)
    await expect(page.locator('.folder-select option:checked')).toHaveText('E2E Import')
    await expect(page.getByRole('heading', { name: 'No scan results yet' })).toBeVisible()

    await scan(page, ['done'])
    await expect(page.locator('.import-row')).toHaveCount(importBooks.length)
    expect(await rowFolders(page)).toEqual(importBooks)
    await expect(page.locator('.import-row .folder-name')).toHaveText([
      folder.Allan,
      'Barsoom',
      'Captain Nemo',
      folder.Pellucidar,
      folder.Tanar,
    ])
    await expect(page.locator('.scan-meta')).toHaveText(/Last scanned just now\s+·\s+5 unmatched/)
    await expect(page.locator('.summary-pill')).toHaveText('5 items')

    // Tags: the title, author and series the files carry, with the folder when it says otherwise;
    // the folder alone when there are none.
    const princess = importRow(page, folder.Princess)
    await expect(princess.locator('.folder-meta')).toHaveText('Edgar Rice Burroughs - Barsoom')
    await expect(princess.locator('.folder-origin')).toHaveText(`Folder: ${folder.Princess}`)
    await expect(princess.locator('.format-badge')).toHaveText(/m4b/i)
    await expect(princess.locator('.match-status.unsearched')).toBeVisible()
    await expect(princess.locator('input[type="checkbox"]')).toBeDisabled()
    await expect(importRow(page, folder.Pellucidar).locator('.folder-meta')).toHaveCount(0)
    await expect(importRow(page, folder.Pellucidar).locator('.folder-origin')).toHaveCount(0)
    await expect(importRow(page, folder.Tanar).locator('.folder-origin')).toHaveCount(0)

    // The three MP3 parts of one book are one row.
    const allan = importRow(page, folder.Allan)
    await expect(allan.locator('.file-count')).toHaveText('3 files')
    await allan.locator('.grouped-files-summary').click()
    await expect(allan.locator('.grouped-files-summary')).toHaveText(/View grouped files \(3\)/)
    await expect(allan.locator('.grouped-file-label')).toHaveText([
      'Allan Quatermain - Part 01.mp3',
      'Allan Quatermain - Part 02.mp3',
      'Allan Quatermain - Part 03.mp3',
    ])
    await expect(allan.locator('.grouped-file-badge')).toHaveCount(1)

    // The backend keeps the results: the next visit shows them without scanning, also in a browser
    // that has no matches of its own for them, or unreadable ones.
    await page.reload()
    await expect(page.locator('.import-row')).toHaveCount(importBooks.length)
    await expect(page.locator('.scan-meta')).toContainText('5 unmatched')
    const rootFolderId = await page.locator('.folder-select').inputValue()
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await expect(page.locator('.import-row')).toHaveCount(importBooks.length)
    await page.evaluate(
      (id) => localStorage.setItem(`listenarr-import-matches-${id}`, '{not json'),
      rootFolderId,
    )
    await page.reload()
    await expect(page.locator('.import-row')).toHaveCount(importBooks.length)
    await expect(page.locator('.import-row .match-status.unsearched')).toHaveCount(
      importBooks.length,
    )
  })

  test('a root folder removed meanwhile shows no results', async ({ page, listenarr }) => {
    await openLibraryImport(page)
    const second = await listenarr.rootFolder('E2E Second')
    await listenarr.send('DELETE', `/api/v1/rootfolders/${second.id}`)
    await page.locator('.folder-select').selectOption({ label: 'E2E Second' })
    await expect(page.getByRole('heading', { name: 'No scan results yet' })).toBeVisible()
    await expect(page.locator('.import-row')).toHaveCount(0)
  })

  test('shows how long ago the saved results were scanned', async ({ page }) => {
    await openLibraryImport(page)
    await scan(page, ['done'])

    const now = Date.now()
    for (const [offset, label] of [
      [5 * 60_000, '5m ago'],
      [3 * 3_600_000, '3h ago'],
      [2 * 86_400_000, '2d ago'],
    ] as const) {
      await page.clock.setFixedTime(now + offset + 1_000)
      await page.reload()
      await expect(page.locator('.scan-meta')).toContainText(`Last scanned ${label}`)
    }
  })

  test('says when a root folder holds nothing to import', async ({ page }) => {
    await openLibraryImport(page)
    await page.locator('.folder-select').selectOption({ label: 'E2E Empty' })
    await expect(page.getByRole('heading', { name: 'No scan results yet' })).toBeVisible()

    await scan(page, ['done'])
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await expect(page.locator('.import-row')).toHaveCount(0)
  })

  test("switching root folders shows each folder's own saved results", async ({ page }) => {
    await openLibraryImport(page)
    await page.locator('.folder-select').selectOption({ label: 'E2E Second' })
    await scan(page, ['done'])
    expect(await rowFolders(page)).toEqual([folder.Tarzan])

    await page.locator('.folder-select').selectOption({ label: 'E2E Import' })
    await expect(page.getByRole('heading', { name: 'No scan results yet' })).toBeVisible()
    await expect(page.locator('.import-row')).toHaveCount(0)

    await page.locator('.folder-select').selectOption({ label: 'E2E Second' })
    await expect(importRow(page, folder.Tarzan)).toBeVisible()
    expect(await rowFolders(page)).toEqual([folder.Tarzan])
  })

  test('a link from Settings scans the folder it names, once', async ({ page, listenarr }) => {
    const second = await listenarr.rootFolder('E2E Second')
    await openLibraryImport(page, `?rootFolder=${second.id}&scan=1`)
    await expect(importRow(page, folder.Tarzan)).toBeVisible()
    await expect(page.locator('.folder-select option:checked')).toHaveText('E2E Second')
    // The scan request is dropped from the address: a reload shows the saved results, no new scan.
    await expect(page).toHaveURL(new RegExp(`/library-import\\?rootFolder=${second.id}$`))

    let scans = 0
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        request.url().includes('/api/v1/job-events/commands') &&
        JSON.parse(request.postData() ?? '{}').command === 'start'
      )
        scans += 1
    })
    await page.reload()
    await expect(importRow(page, folder.Tarzan)).toBeVisible()
    await expect(page.locator('.folder-select option:checked')).toHaveText('E2E Second')
    expect(scans).toBe(0)
  })

  test('a link to a removed root folder says so and opens the default folder', async ({ page }) => {
    await openLibraryImport(page, '?rootFolder=999999&scan=1')
    const missing = page.getByTestId('requested-folder-missing')
    await expect(missing).toContainText('This root folder no longer exists.')
    await expect(page.locator('.folder-select option:checked')).toHaveText('E2E Import')
    await expect(page).toHaveURL(/\/library-import$/)
    await expect(page.locator('.import-row')).toHaveCount(0)

    await page.locator('.folder-select').selectOption({ label: 'E2E Second' })
    await expect(missing).toHaveCount(0)
  })

  test('a scan skips an unreadable folder, warns about it and keeps the readable books', async ({
    page,
    listenarr,
  }) => {
    const fixture = createUnreadableImportFixture(importBook('Pellucidar').path)
    try {
      const response = await listenarr.send('POST', '/api/v1/rootfolders', {
        name: 'E2E Permission Scan',
        path: fixture.root,
        isDefault: false,
        caseSensitivityMode: 'Sensitive',
      })
      const root = (await response.json()) as { id: number }
      await openLibraryImport(page, `?rootFolder=${root.id}`)
      await scan(page, ['done'])
      await expect(page.locator('.scan-warning')).toContainText(
        'One path could not be read and was skipped. Other readable library-import results were preserved.',
      )
      await expect(page.locator('.import-row')).toHaveCount(importBooks.length - 1)
      expect(await rowFolders(page)).toEqual(
        importBooks.filter((name) => name !== folder.Pellucidar),
      )
    } finally {
      fixture.cleanup()
    }
  })

  test('a scan of a root folder that disappeared fails with the reason', async ({ page }) => {
    await openLibraryImport(page)
    await rm(hostPath('/e2e/import'), { recursive: true, force: true })
    await scanButton(page).click()
    // The results area says the scan failed, and why
    await expect(page.getByTestId('scan-error')).toContainText('Folder not accessible', {
      timeout: 60_000,
    })
    // The scan the server ended failed (not canceled, nor done with nothing), and Cancel Scan has nothing to cancel
    await expect(page.locator('.scan-section')).toHaveAttribute('data-scan-status', 'failed')
    await expect(page.getByTestId('cancel-scan-button')).toBeDisabled()
    await expect(page.locator('.import-row')).toHaveCount(0)
  })

  test('without SignalR, the periodic check reports a scan that failed', async ({ page }) => {
    await page.route('**/hubs/**', (route) => route.abort())
    await page.routeWebSocket(/\/hubs\//, (socket) => socket.close())
    await openLibraryImport(page)
    await rm(hostPath('/e2e/import'), { recursive: true, force: true })
    await scanButton(page).click()
    await expect(page.getByTestId('scan-error')).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('.import-row')).toHaveCount(0)
  })

  test('without SignalR, the periodic check brings the results of the scan once it is ready', async ({
    page,
  }) => {
    // The realtime hub is unreachable: the scan completion only comes from the tab's periodic check of
    // the server's latest event (every 30 s), well inside the scan's 60 s wait.
    await page.route('**/hubs/**', (route) => route.abort())
    await page.routeWebSocket(/\/hubs\//, (socket) => socket.close())
    await openLibraryImport(page)
    await scan(page, ['done'])
    await expect(page.locator('.import-row')).toHaveCount(importBooks.length)
  })
})
