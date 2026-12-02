import { execFileSync } from 'node:child_process'
import { cp, mkdir } from 'node:fs/promises'
import { hostPath } from '../support/docker-stack.js'
import {
  expect,
  importRow,
  openLibraryImport,
  scan,
  startMatchingButton,
  test,
} from './support/test.js'
import { folder } from './support/import-folders.js'
import type { UnmatchedFileItem } from '../../src/types/index.js'

const product = (
  asin: string,
  seconds: number,
  title = 'Allan Quatermain',
  author = 'H. Rider Haggard',
) => ({
  asin,
  title,
  authors: [{ name: author }],
  runtime: seconds / 60,
  region: 'us',
})

test('Repair ranks against real registered files without trusting the existing catalogue match', async ({
  page,
  listenarr,
}) => {
  await openLibraryImport(page)
  await scan(page)
  const root = await listenarr.rootFolder('E2E Import')
  const { items } = await listenarr.get<{ items: UnmatchedFileItem[] }>(
    `/api/v1/rootfolders/${root.id}/unmatched`,
  )
  const scanned = items.find((item) => item.title === 'Allan Quatermain')!
  const originalAsin = 'B00REPAIR1'
  const directory = '/e2e/library/Repair Example'
  await mkdir(hostPath(directory), { recursive: true })
  const files = await Promise.all(
    scanned.sourceFiles!.map(async (source, index) => {
      const destination = `${directory}/${index}.mp3`
      await cp(hostPath(source), hostPath(destination))
      return destination
    }),
  )
  const response = await listenarr.send('POST', '/api/v1/library/add', {
    metadata: {
      asin: originalAsin,
      title: 'Allan Quatermain',
      authors: [],
      runtime: 60,
      region: 'us',
    },
    destinationPath: directory,
    monitored: false,
    autoSearch: false,
  })
  const { audiobook } = await response.json()
  await listenarr.send('PUT', `/api/v1/library/${audiobook.id}`, { authors: ['H. Rider Haggard'] })
  const imported = await listenarr.send('POST', '/api/v1/library/manual-import', {
    path: directory,
    mode: 'interactive',
    action: 'none',
    includeCompanionFiles: false,
    cleanupEmptySourceFolders: false,
    items: files.map((fullPath) => ({ fullPath, matchedAudiobookId: audiobook.id })),
  })
  expect((await imported.json()).importedCount).toBe(scanned.sourceFiles!.length)
  const book = await listenarr.get<{ files: { durationSeconds: number }[] }>(
    `/api/v1/library/${audiobook.id}`,
  )
  expect(book.files.every((file) => file.durationSeconds > 0)).toBe(true)
  const seconds = book.files.reduce((sum, file) => sum + file.durationSeconds, 0)
  await page.route('**/api/v1/search', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([product(originalAsin, 3600), product('B00REPAIR2', seconds)]),
    }),
  )
  await page.goto(`/audiobooks/${audiobook.id}`)
  await page.locator('button[aria-label="Repair Book"]').click()
  await page.getByTestId('match-asin').clear()
  await page.getByTestId('match-search').click()
  const results = page.getByTestId('find-match-result')
  await expect(results).toHaveCount(2)
  await expect(results.nth(0).getByTestId('find-match-confidence')).toContainText('100%')
  await expect(results.nth(1).getByTestId('find-match-confidence')).toContainText('30%')
  await expect(results.nth(0).getByTestId('find-match-confidence')).toHaveAttribute(
    'title',
    /Recorded file duration:/,
  )
  await expect(page.getByTestId('repair-confirm')).toBeDisabled()
  await results.nth(0).click()
  await expect(page.getByTestId('repair-confirm')).toBeEnabled()
  expect((await listenarr.book(audiobook.id)).asin).toBe(originalAsin)
})

test('manual search shows confidence against real scanned audio and retains an override', async ({
  page,
  listenarr,
}) => {
  await openLibraryImport(page)
  await scan(page)
  const root = await listenarr.rootFolder('E2E Import')
  const { items } = await listenarr.get<{ items: UnmatchedFileItem[] }>(
    `/api/v1/rootfolders/${root.id}/unmatched`,
  )
  const seconds = items.find((item) => item.title === 'Allan Quatermain')!.durationSeconds!
  await page.route('**/api/v1/search', async (route) =>
    route.request().postDataJSON()?.title === 'Allan Quatermain'
      ? route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([product('B00EDIT001', 600), product('B00EDIT002', seconds)]),
        })
      : route.continue(),
  )
  const row = importRow(page, folder.Allan)
  await row.getByTitle('Search for a match', { exact: true }).click()
  const results = page.getByTestId('find-match-result')
  await expect(results).toHaveCount(2)
  await expect(results.nth(0).getByTestId('find-match-confidence')).toContainText('100%')
  await expect(results.nth(1).getByTestId('find-match-confidence')).toContainText('30%')
  await results.nth(1).click()
  await page.getByTestId('find-match-confirm').click()
  await expect(row.getByTestId('import-match-confidence')).toHaveText('Manual match: 30%')
  await page.reload()
  await expect(row.getByTestId('import-match-confidence')).toHaveText('Manual match: 30%')
})

test('the real scanner totals every track rather than only the representative file', async ({
  page,
  listenarr,
}) => {
  await openLibraryImport(page)
  await scan(page)
  const root = await listenarr.rootFolder('E2E Import')
  const { items } = await listenarr.get<{ items: UnmatchedFileItem[] }>(
    `/api/v1/rootfolders/${root.id}/unmatched`,
  )
  const book = items.find((item) => item.title === 'Allan Quatermain')!
  expect(book.sourceFiles!.length).toBeGreaterThan(1)
  // Independently run the container's system probe. Its MP3 padding can differ slightly
  // from Listenarr's bundled probe; that cannot account for a whole missing track.
  const durations = book.sourceFiles!.map((file) =>
    Number(
      execFileSync(
        'docker',
        [
          'exec',
          process.env.LISTENARR_E2E_CONTAINER!,
          'ffprobe',
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          file,
        ],
        { encoding: 'utf8' },
      ).trim(),
    ),
  )
  expect(book.durationSeconds).toBeGreaterThan(Math.max(...durations))
  expect(
    Math.abs(book.durationSeconds! - durations.reduce((sum, seconds) => sum + seconds, 0)),
  ).toBeLessThan(0.1 * durations.length)
})

for (const scenario of ['closest', 'tie', 'wrong-work', 'short-clip'] as const) {
  test(`real scanned audio ranks catalogue editions: ${scenario}`, async ({ page, listenarr }) => {
    await openLibraryImport(page)
    await scan(page)
    const root = await listenarr.rootFolder('E2E Import')
    const { items } = await listenarr.get<{ items: UnmatchedFileItem[] }>(
      `/api/v1/rootfolders/${root.id}/unmatched`,
    )
    const seconds = items.find((item) => item.title === 'Allan Quatermain')!.durationSeconds!
    expect(seconds).toBeGreaterThan(0)
    const candidates =
      scenario === 'closest'
        ? [product('B00EDIT001', 600), product('B00EDIT002', seconds)]
        : scenario === 'tie'
          ? [product('B00EDIT001', seconds), product('B00EDIT002', seconds)]
          : scenario === 'wrong-work'
            ? [
                product('B00EDIT001', seconds, 'An Unrelated Book'),
                product('B00EDIT002', seconds, 'Allan Quatermain', 'Another Author'),
              ]
            : [product('B00EDIT001', 600)]
    await page.route('**/api/v1/search', async (route) =>
      route.request().postDataJSON()?.title === 'Allan Quatermain'
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(candidates),
          })
        : route.continue(),
    )
    await startMatchingButton(page).click()
    await expect(page.locator('.processing-label')).toHaveCount(0, { timeout: 60000 })
    const row = importRow(page, folder.Allan)
    if (scenario === 'closest') {
      await expect(row.locator('.match-title')).toHaveAttribute('title', 'ASIN: B00EDIT002')
      await expect(row.getByTestId('import-match-confidence')).toHaveText('Match confidence: 100%')
    } else {
      await expect(row.locator('input[type="checkbox"]')).not.toBeChecked()
      await expect(row.getByTestId('import-match-confidence')).toHaveText(
        scenario === 'tie'
          ? 'Similar editions: 100%'
          : scenario === 'wrong-work'
            ? 'Match confidence: 0%'
            : 'Low confidence: 30%',
      )
    }
    if (scenario === 'tie') {
      await row.getByTestId('import-match-confidence').click()
      await page.getByTestId('import-ranked-candidate').nth(1).click()
      await page.getByTestId('find-match-confirm').click()
      await expect(row.locator('.match-title')).toHaveAttribute('title', 'ASIN: B00EDIT002')
      await expect(row.getByTestId('import-match-confidence')).toHaveText('Manual match: 100%')
      await page.reload()
      await expect(row.getByTestId('import-match-confidence')).toHaveText('Manual match: 100%')
    }
  })
}
