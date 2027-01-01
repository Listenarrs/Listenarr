import { execFileSync, spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { hostPath } from '../support/docker-stack.js'
import {
  expect,
  importRow,
  openLibraryImport,
  scan,
  startMatchingButton,
  test,
} from './support/test.js'
import { folder, importBook } from './support/import-folders.js'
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
  await scan(page, ['done'])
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

test('Repair saves the duration-compatible edition and region without changing recorded files', async ({
  page,
  listenarr,
}) => {
  const directory = '/e2e/library/Complete Repair'
  await mkdir(hostPath(directory), { recursive: true })
  const files = ['01.m4b', '02.m4b'].map((name) => `${directory}/${name}`)
  for (const file of files) {
    execFileSync('docker', [
      'exec',
      '--user',
      `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
      process.env.LISTENARR_E2E_CONTAINER!,
      'ffmpeg',
      '-nostdin',
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=22050:cl=mono',
      '-t',
      '30',
      '-c:a',
      'aac',
      '-metadata',
      'album=Allan Quatermain',
      '-metadata',
      'artist=H. Rider Haggard',
      file,
    ])
  }
  const hashes = await Promise.all(
    files.map(async (file) =>
      createHash('sha256')
        .update(await readFile(hostPath(file)))
        .digest('hex'),
    ),
  )
  const added = await listenarr.send('POST', '/api/v1/library/add', {
    metadata: {
      asin: 'B00REPAIR1',
      title: 'Allan Quatermain',
      authors: [],
      runtime: 60,
      region: 'us',
    },
    destinationPath: directory,
    monitored: false,
    autoSearch: false,
  })
  const { audiobook } = await added.json()
  const id = audiobook.id
  await listenarr.send('PUT', `/api/v1/library/${id}`, { authors: ['H. Rider Haggard'] })
  const imported = await listenarr.send('POST', '/api/v1/library/manual-import', {
    path: directory,
    mode: 'interactive',
    action: 'none',
    includeCompanionFiles: false,
    cleanupEmptySourceFolders: false,
    items: files.map((fullPath) => ({ fullPath, matchedAudiobookId: id })),
  })
  expect((await imported.json()).importedCount).toBe(2)
  type Book = {
    asin: string
    runtime: number
    narrators: string[]
    files: { id: number; path: string; durationSeconds: number }[]
  }
  const before = await listenarr.get<Book>(`/api/v1/library/${id}`)
  expect(before.files).toHaveLength(2)
  expect(before.files.reduce((sum, file) => sum + file.durationSeconds, 0)).toBeCloseTo(60, 0)
  await page.route('**/api/v1/search', (route) =>
    route.fulfill({
      status: 200,
      json: [product('B00REPAIR1', 3600), { ...product('B00REPAIR2', 60), region: 'uk' }],
    }),
  )
  await page.goto(`/audiobooks/${id}`)
  await page.getByRole('button', { name: 'Repair Book', exact: true }).click()
  await page.getByTestId('match-asin').clear()
  await page.getByTestId('match-search').click()
  const result = page.getByTestId('find-match-result').filter({ hasText: 'B00REPAIR2' })
  await expect(result.getByTestId('find-match-confidence')).toContainText('100%')
  await result.click()
  await page.getByTestId('repair-confirm').click()
  await page
    .locator('.confirm-dialog')
    .getByRole('button', { name: 'Repair 1', exact: true })
    .click()
  await expect(page.getByTestId(`repair-result-${id}`)).toHaveAttribute(
    'data-result-state',
    'done',
    { timeout: 60_000 },
  )
  const after = await listenarr.get<Book>(`/api/v1/library/${id}`)
  expect(after.asin).toBe('B00REPAIR2')
  expect(after.runtime).toBe(1)
  expect(after.narrators).toContain('Fixture Narrator')
  expect(after.files).toEqual(before.files)
  const identifiers = await listenarr.get<{
    identifiers: { type: string; value: string; region: string; isPrimary: boolean }[]
  }>(`/api/v1/library/${id}/identifiers`)
  expect(
    identifiers.identifiers.filter(
      (identifier) => identifier.type === 'Asin' && identifier.isPrimary,
    ),
  ).toEqual([expect.objectContaining({ value: 'B00REPAIR2', region: 'uk' })])
  await page.keyboard.press('Escape')
  await expect(page.getByTestId(`repair-result-${id}`)).toHaveCount(0)
  await page.reload()
  expect((await listenarr.get<Book>(`/api/v1/library/${id}`)).files).toEqual(before.files)
  expect((await listenarr.book(id)).asin).toBe('B00REPAIR2')
  expect(
    await Promise.all(
      files.map(async (file) =>
        createHash('sha256')
          .update(await readFile(hostPath(file)))
          .digest('hex'),
      ),
    ),
  ).toEqual(hashes)
})

test('a corrupt discovered track prevents automatic matching despite an exact playable duration', async ({
  page,
  listenarr,
}) => {
  await openLibraryImport(page)
  await scan(page, ['done'])
  const root = await listenarr.rootFolder('E2E Import')
  const saved = () =>
    listenarr.get<{ items: UnmatchedFileItem[] }>(`/api/v1/rootfolders/${root.id}/unmatched`)
  const original = (await saved()).items.find((item) => item.title === 'Allan Quatermain')!
  expect(original.durationSeconds).toBeGreaterThan(0)
  const corrupt = `${importBook('Allan').directory}/Allan Quatermain - Part 04.mp3`
  await writeFile(hostPath(corrupt), 'Intentionally corrupt synthetic audio fixture\n')
  const probe = spawnSync(
    'docker',
    [
      'exec',
      process.env.LISTENARR_E2E_CONTAINER!,
      'ffprobe',
      '-v',
      'error',
      '-show_format',
      '-of',
      'json',
      corrupt,
    ],
    { encoding: 'utf8' },
  )
  expect(probe.error).toBeUndefined()
  expect(probe.status, probe.stdout + probe.stderr).toBeGreaterThan(0)
  await scan(page, ['done'])
  const rescanned = (await saved()).items.find((item) => item.title === 'Allan Quatermain')!
  expect(rescanned.fileCount).toBe(original.fileCount + 1)
  expect(rescanned.sourceFiles).toEqual(expect.arrayContaining([...original.sourceFiles!, corrupt]))
  expect(rescanned.durationSeconds ?? null, JSON.stringify({ original, rescanned })).toBeNull()
  await page.route('**/api/v1/search', (route) =>
    route.request().postDataJSON()?.title === 'Allan Quatermain'
      ? route.fulfill({ status: 200, json: [product('B00EDIT001', original.durationSeconds!)] })
      : route.continue(),
  )
  await startMatchingButton(page).click()
  await expect(page.locator('.processing-label')).toHaveCount(0, { timeout: 60_000 })
  const row = importRow(page, folder.Allan)
  await expect(row.locator('input[type="checkbox"]')).not.toBeChecked()
  await expect(row.getByTestId('import-match-confidence')).toHaveText('Low confidence: 37%')
  await expect(row.getByTestId('import-match-confidence')).toHaveAttribute(
    'title',
    /Scanned audio: Unknown/,
  )
})

test('manual search shows confidence against real scanned audio and retains an override', async ({
  page,
  listenarr,
}) => {
  await openLibraryImport(page)
  await scan(page, ['done'])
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
  await scan(page, ['done'])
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
    await scan(page, ['done'])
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
