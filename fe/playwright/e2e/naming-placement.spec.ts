import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { posix } from 'node:path'
import {
  fileExists,
  createNativeLibraryFixture,
  crashDuringInitialClaim,
  hostPath,
  holdQueuedPlacementMove,
  crashPublishedPlacementMove,
  releasePublishedPlacementMove,
  restartAppOnSameRoot,
  seedLegacyBasePath,
} from '../support/docker-stack.js'
import { importBook } from './support/import-folders.js'
import { expect, test, type LibraryBook, type ListenarrApi } from './support/test.js'

type PlacementBook = LibraryBook & { basePath: string; files: { path: string }[] }
type Move = { status: string; requestedPath: string; error?: string }
type Relocation = { relocationId: string; status: string; completedJobs: number }
type HistoryEntry = {
  eventType: string
  source: string
  correlationId?: string
  message?: string
  data?: string
}
const settingsPath = '/api/v1/configuration/settings'
const sourceRoot = '/e2e/placement-source'
const targetRoot = '/e2e/placement-target'
const relocatedRoot = '/e2e/placement-relocated'
const author = 'Canonical Author'
const subtitle = 'Separate Subtitle'
const audioFixture = importBook('Pellucidar').files[0]!

async function naming(
  api: ListenarrApi,
  fileNamingPattern: string,
  folderNamingPattern = '{Author}/{Title}',
  outputRoot = sourceRoot,
) {
  const settings = await api.get<Record<string, unknown>>(settingsPath)
  await api.send('POST', settingsPath, {
    ...settings,
    outputPath: outputRoot,
    folderNamingPattern,
    fileNamingPattern,
    enableCoverArtDownload: false,
    enableMetadataProcessing: true,
  })
}

async function createRoot(api: ListenarrApi, name: string, path: string, native = false) {
  // All these folders use the same mounted filesystem as the existing seed roots.
  const seed = await api.get<{ name: string; caseSensitivityMode: string }[]>('/api/v1/rootfolders')
  const mode = native
    ? 'Sensitive'
    : seed.find((root) => root.name === 'E2E Library')?.caseSensitivityMode
  expect(mode).toBeTruthy()
  if (!native) await mkdir(hostPath(path), { recursive: true })
  const response = await api.send('POST', '/api/v1/rootfolders', {
    name,
    path,
    isDefault: false,
    caseSensitivityMode: mode,
  })
  return (await response.json()) as { id: number; caseSensitivityMode: string }
}

async function addBook(
  api: ListenarrApi,
  title: string,
  destinationPath: string,
  root = sourceRoot,
) {
  const metadata = { title, subtitle, authors: ['Translator - translator', author] }
  const preview = await api.send('POST', '/api/v1/library/preview-path', {
    metadata,
    destinationRoot: root,
  })
  expect((await preview.json()).fullPath).toBe(`${root}/${author}/${title}`)
  const response = await api.send('POST', '/api/v1/library/add', {
    metadata,
    monitored: false,
    autoSearch: false,
    destinationPath,
    destinationRoot: root,
  })
  const { audiobook } = (await response.json()) as { audiobook: { id: number } }
  expect((await api.book(audiobook.id)).basePath).toBe(destinationPath)
  return audiobook.id
}

async function sha(path: string) {
  return createHash('sha256')
    .update(await readFile(hostPath(path)))
    .digest('hex')
}

async function readBook(api: ListenarrApi, id: number): Promise<PlacementBook> {
  const book = await api.book(id)
  expect(book.basePath).toBeTruthy()
  expect(book.files?.length).toBeGreaterThan(0)
  return book as PlacementBook
}

async function importAndRetry(
  api: ListenarrApi,
  id: number,
  destination: string,
  relativeFile: string,
) {
  const incoming = `/e2e/import/placement-${id}`
  const file = `${incoming}/track.m4b`
  await mkdir(hostPath(incoming), { recursive: true })
  await copyFile(hostPath(audioFixture), hostPath(file))
  const payload = {
    path: incoming,
    mode: 'interactive',
    action: 'copy',
    includeCompanionFiles: false,
    items: [{ fullPath: file, relativePath: 'track.m4b', matchedAudiobookId: id }],
  }
  const expected = `${destination}/${relativeFile}`
  const hash = await sha(file)
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await api.send('POST', '/api/v1/library/manual-import', payload)
    const { results } = await response.json()
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ success: true, destinationPath: expected })
    const saved = await readBook(api, id)
    expect(saved.basePath).toBe(destination)
    expect(saved.files.map((f) => f.path)).toEqual([expected])
    expect(await sha(expected)).toBe(hash)
  }
  return { path: expected, hash }
}

async function assertPlacement(
  api: ListenarrApi,
  id: number,
  folder: string,
  file: string,
  hash: string,
) {
  const book = await readBook(api, id)
  expect(book.basePath).toBe(folder)
  expect(book.files.map((f) => f.path)).toEqual([`${folder}/${file}`])
  expect(await sha(`${folder}/${file}`)).toBe(hash)
}

async function awaitMove(api: ListenarrApi, jobId: string, destination: string) {
  let job: Move | undefined
  await expect
    .poll(
      async () => {
        job = await api.get<Move>(`/api/v1/library/move/${jobId}`)
        return job.status
      },
      { timeout: 60_000 },
    )
    .toMatch(/^(Completed|Failed|NeedsAttention|Superseded)$/i)
  expect(job).toMatchObject({ status: 'Completed', requestedPath: destination })
}

async function awaitScan(api: ListenarrApi, id: number, path: string) {
  const response = await api.send('POST', `/api/v1/library/${id}/scan`, { path })
  const { jobId } = (await response.json()) as { jobId: string }
  expect(jobId).toBeTruthy()
  await expect
    .poll(
      async () => {
        const job = await api.get<{ status: string }>(`/api/v1/library/scan/${jobId}`)
        return job.status
      },
      { timeout: 60_000 },
    )
    .toBe('Completed')
}

async function assertMoveScans(api: ListenarrApi, id: number, physicalTarget: string) {
  let history: HistoryEntry[] = []
  await expect
    .poll(
      async () => {
        history = await api.get<HistoryEntry[]>(`/api/v1/history/audiobook/${id}`)
        const moveScans = history.filter(
          (e) => e.source === 'LibraryScan' && e.correlationId?.startsWith('move:'),
        )
        return moveScans.some(
          (e) =>
            e.eventType === 'ScanCompleted' && e.data && JSON.parse(e.data).Path === physicalTarget,
        )
      },
      { timeout: 60_000 },
    )
    .toBe(true)
  const terminal = history.filter(
    (e) => e.source === 'LibraryScan' && e.correlationId?.startsWith('move:'),
  )
  expect(terminal.filter((e) => e.eventType === 'ScanFailed')).toEqual([])
}

test.describe('Audiobook naming and placement lifecycle', () => {
  test.use({ placementWorkers: true })

  test('every naming variable agrees across catalog preview and real multi-file import', async ({
    listenarr,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    const metadata = {
      title: 'Token Book',
      subtitle: 'Extra',
      edition: 'Revised',
      authors: ['Token Author'],
      narrators: ['Token Narrator'],
      publisher: 'Token Press',
      language: 'English',
      series: 'Token Series',
      seriesNumber: '4.5',
      asin: 'B0TOKEN001',
      publishYear: '2024',
    }
    const folderPattern =
      '{author}/{series}/{seriesnumber:00} - {title} - {subtitle} ({DiskNumber:00})/{edition} - {narrator}/{publisher}/{language}/{asin}/{year}/[{ChapterNumber:00}]'
    const filePattern =
      '{Title} - {Subtitle} - {Edition} - {Author} - {Narrator} - {Series} - {SeriesNumber:00} - {Publisher} - {Language} - {Asin} - {Year} - {Quality}'
    const multiFilePattern = `Disc {DiskNumber:00}/${filePattern} - Part {ChapterNumber:00}`
    const settings = await listenarr.get<Record<string, unknown>>(settingsPath)
    await listenarr.send('POST', settingsPath, {
      ...settings,
      outputPath: sourceRoot,
      folderNamingPattern: folderPattern,
      fileNamingPattern: filePattern,
      multiFileNamingPattern: multiFilePattern,
      enableCoverArtDownload: false,
      enableMetadataProcessing: true,
    })
    const expectedFolder =
      'Token Author/Token Series/4.5 - Token Book - Extra/Revised - Token Narrator/Token Press/English/B0TOKEN001/2024'
    const destination = `${sourceRoot}/${expectedFolder}`
    const preview = await listenarr.send('POST', '/api/v1/library/preview-path', {
      metadata,
      destinationRoot: sourceRoot,
    })
    expect(await preview.json()).toMatchObject({
      relativePath: expectedFolder,
      fullPath: destination,
    })
    const profile = await listenarr.send('POST', '/api/v1/qualityprofile', {
      name: 'Token WAV',
      preferredFormats: ['wav'],
      qualities: [],
      isDefault: false,
    })
    const response = await listenarr.send('POST', '/api/v1/library/add', {
      metadata,
      qualityProfileId: (await profile.json()).id,
      monitored: false,
      autoSearch: false,
      destinationRoot: sourceRoot,
    })
    const {
      audiobook: { id },
    } = (await response.json()) as { audiobook: { id: number } }
    expect((await listenarr.book(id)).basePath).toBe(destination)

    // One second of 8 kHz, 16-bit mono PCM: actual ffprobe bitrate is approximately
    // 128,000 bits/s, not 128,000 kbps. Distinct samples prove correct chapter mapping.
    const incoming = `/e2e/import/all-tokens-${id}`
    const expected = []
    const items = []
    for (const number of [1, 2]) {
      const part = String(number).padStart(2, '0')
      const relativePath = `Disc ${part}/Chapter ${part}.wav`
      const fullPath = `${incoming}/${relativePath}`
      const bytes = Buffer.alloc(16044, number)
      bytes.write('RIFF', 0)
      bytes.writeUInt32LE(bytes.length - 8, 4)
      bytes.write('WAVEfmt ', 8)
      bytes.writeUInt32LE(16, 16)
      bytes.writeUInt16LE(1, 20)
      bytes.writeUInt16LE(1, 22)
      bytes.writeUInt32LE(8000, 24)
      bytes.writeUInt32LE(16000, 28)
      bytes.writeUInt16LE(2, 32)
      bytes.writeUInt16LE(16, 34)
      bytes.write('data', 36)
      bytes.writeUInt32LE(bytes.length - 44, 40)
      await mkdir(hostPath(posix.dirname(fullPath)), { recursive: true })
      await writeFile(hostPath(fullPath), bytes)
      items.push({ fullPath, relativePath, matchedAudiobookId: id })
      expected.push({
        path: `${destination}/Disc ${part}/Token Book - Extra - Revised - Token Author - Token Narrator - Token Series - 4.5 - Token Press - English - B0TOKEN001 - 2024 - 128kbps - Part ${part}.wav`,
        hash: createHash('sha256').update(bytes).digest('hex'),
      })
    }
    const payload = {
      path: incoming,
      mode: 'interactive',
      action: 'copy',
      includeCompanionFiles: false,
      items,
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const imported = await listenarr.send('POST', '/api/v1/library/manual-import', payload)
      const { results } = await imported.json()
      expect(results).toHaveLength(2)
      expect(results.every((result: { success: boolean }) => result.success)).toBe(true)
      const book = await readBook(listenarr, id)
      expect(book.basePath).toBe(destination)
      expect(book.files.map((file) => file.path).sort()).toEqual(
        expected.map((file) => file.path).sort(),
      )
      for (const file of expected) expect(await sha(file.path)).toBe(file.hash)
    }
  })

  test('interrupted published move fences destination changes until recovered', async ({
    listenarr,
  }) => {
    test.setTimeout(240_000)
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await createRoot(listenarr, 'Placement Target', targetRoot)
    await naming(listenarr, 'Chapters/{Title}')
    const title = 'Interrupted Placement Fence'
    const source = `${sourceRoot}/${author}/${title}`
    const target = `${targetRoot}/Chosen/${title}`
    const rejected = `${targetRoot}/Rejected/${title}`
    const relative = `Chapters/${title}.m4b`
    const id = await addBook(listenarr, title, source)
    const imported = await importAndRetry(listenarr, id, source, relative)
    const jobId = await crashPublishedPlacementMove(id, () =>
      listenarr.send('POST', `/api/v1/library/${id}/move`, {
        sourcePath: source,
        destinationPath: target,
        moveFiles: true,
        deleteEmptySource: false,
      }),
    )
    try {
      expect(await listenarr.get<Move>(`/api/v1/library/move/${jobId}`)).toMatchObject({
        status: 'Running',
      })
      const before = await listenarr.book(id)
      expect(before.basePath).toBe(source)
      expect(before.files?.map((f) => f.path)).toEqual([imported.path])
      expect(await sha(`${target}/${relative}`)).toBe(imported.hash)
      for (const [method, path, payload] of [
        [
          'POST',
          `/api/v1/library/${id}/move`,
          { sourcePath: source, destinationPath: rejected, moveFiles: false },
        ],
        ['PUT', `/api/v1/library/${id}`, { basePath: rejected }],
        ['PUT', `/api/v1/library/${id}`, { filePath: `${rejected}/${relative}` }],
      ] as const) {
        const response = await listenarr.send(method, path, payload, 409)
        expect(await response.json()).toMatchObject({ code: 'move_already_active' })
      }
      const bulk = await listenarr.send('POST', '/api/v1/library/bulk-update', {
        ids: [id],
        updates: {},
        pathChange: { mode: 'MetadataOnly', destinationRootOrPath: targetRoot },
      })
      expect((await bulk.json()).results).toEqual([
        expect.objectContaining({ id, success: false, pathChangeOutcome: 'failed' }),
      ])
      expect(await listenarr.book(id)).toMatchObject({ basePath: source, files: before.files })
      expect(await sha(`${target}/${relative}`)).toBe(imported.hash)
      expect(await fileExists(`${rejected}/${relative}`)).toBe(false)
    } finally {
      await releasePublishedPlacementMove(jobId)
    }
    await awaitMove(listenarr, jobId, target)
    await assertMoveScans(listenarr, id, `${target}/Chapters`)
    await assertPlacement(listenarr, id, target, relative, imported.hash)
    await listenarr.send('POST', `/api/v1/library/${id}/move`, {
      sourcePath: target,
      destinationPath: rejected,
      moveFiles: false,
    })
    expect((await listenarr.book(id)).basePath).toBe(rejected)
    expect(await sha(`${target}/${relative}`)).toBe(imported.hash)
  })

  test('queued move fences every destination rewrite across restart and releases on completion', async ({
    listenarr,
  }) => {
    test.setTimeout(180_000)
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await createRoot(listenarr, 'Placement Target', targetRoot)
    await naming(listenarr, 'Chapters/{Title}')
    const title = 'Queued Placement Fence'
    const source = `${sourceRoot}/${author}/${title}`
    const target = `${targetRoot}/Chosen/${title}`
    const rejected = `${targetRoot}/Rejected/${title}`
    const relative = `Chapters/${title}.m4b`
    const id = await addBook(listenarr, title, source)
    const imported = await importAndRetry(listenarr, id, source, relative)
    const before = await listenarr.book(id)
    await holdQueuedPlacementMove(id, true)
    let jobId: string
    try {
      const response = await listenarr.send('POST', `/api/v1/library/${id}/move`, {
        sourcePath: source,
        destinationPath: target,
        moveFiles: true,
        deleteEmptySource: false,
      })
      jobId = (await response.json()).jobId
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await listenarr.get<Move>(`/api/v1/library/move/${jobId}`)).toMatchObject({
          status: 'Queued',
        })
        const move = await listenarr.send(
          'POST',
          `/api/v1/library/${id}/move`,
          {
            sourcePath: source,
            destinationPath: rejected,
            moveFiles: false,
          },
          409,
        )
        expect(await move.json()).toMatchObject({ code: 'move_already_active' })
        const legacy = await listenarr.send(
          'PUT',
          `/api/v1/library/${id}`,
          { basePath: rejected },
          409,
        )
        expect(await legacy.json()).toMatchObject({ code: 'move_already_active' })
        const legacyFile = await listenarr.send(
          'PUT',
          `/api/v1/library/${id}`,
          { filePath: `${rejected}/${relative}` },
          409,
        )
        expect(await legacyFile.json()).toMatchObject({ code: 'move_already_active' })
        const bulk = await listenarr.send('POST', '/api/v1/library/bulk-update', {
          ids: [id],
          updates: {},
          pathChange: { mode: 'MetadataOnly', destinationRootOrPath: targetRoot },
        })
        expect((await bulk.json()).results).toEqual([
          expect.objectContaining({ id, success: false, pathChangeOutcome: 'failed' }),
        ])
        await listenarr.send('PUT', `/api/v1/library/${id}`, { monitored: true })
        const updated = await listenarr.book(id)
        expect(updated.monitored).toBe(true)
        expect(updated.filePath).toBe(before.filePath)
        await assertPlacement(listenarr, id, source, relative, imported.hash)
        expect(await fileExists(`${rejected}/${relative}`)).toBe(false)
        if (attempt === 0) await restartAppOnSameRoot()
      }
    } finally {
      await holdQueuedPlacementMove(id, false)
    }
    await awaitMove(listenarr, jobId!, target)
    await assertMoveScans(listenarr, id, `${target}/Chapters`)
    await assertPlacement(listenarr, id, target, relative, imported.hash)
    // Metadata-only relocation intentionally changes references, not bytes.
    await listenarr.send('POST', `/api/v1/library/${id}/move`, {
      sourcePath: target,
      destinationPath: rejected,
      moveFiles: false,
    })
    expect((await listenarr.book(id)).basePath).toBe(rejected)
    expect(await sha(`${target}/${relative}`)).toBe(imported.hash)
    expect(await fileExists(`${rejected}/${relative}`)).toBe(false)
  })

  test('canonical preview, custom import retry, and browser organize agree on title and subtitle', async ({
    page,
    listenarr,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, '{Title}')
    const title = 'Naming Lifecycle Book'
    const custom = `${sourceRoot}/Favorites/Custom Folder`
    const id = await addBook(listenarr, title, custom)
    // Even an exact metadata match elsewhere cannot silently relocate an empty book.
    const unrelated = `${sourceRoot}/${author}/${title}`
    const unrelatedFile = `${unrelated}/${title}.m4b`
    await mkdir(hostPath(unrelated), { recursive: true })
    await mkdir(hostPath(custom), { recursive: true })
    await copyFile(hostPath(audioFixture), hostPath(unrelatedFile))
    const unrelatedHash = await sha(unrelatedFile)
    await awaitScan(listenarr, id, unrelated)
    const unclaimed = await listenarr.book(id)
    expect(unclaimed.basePath).toBe(custom)
    expect(unclaimed.files ?? []).toEqual([])
    expect(await sha(unrelatedFile)).toBe(unrelatedHash)
    // This directory is also the later organize target's parent. Remove only
    // the test's deliberate decoy so it cannot affect the organize scenario.
    await rm(hostPath(unrelatedFile))
    const imported = await importAndRetry(listenarr, id, custom, `${title}.m4b`)
    await naming(listenarr, 'Chapters/MP3/{Title} - {Subtitle}', '{Author}/{Title}/{Subtitle}')
    const organized = `${sourceRoot}/${author}/${title}/${subtitle}`
    await page.goto(`/audiobooks/${id}`)
    await page.getByRole('button', { name: 'Organize Files', exact: true }).click()
    await expect(page.locator('.rename-path-value--new')).toHaveText([
      organized,
      `${title} - ${subtitle}.m4b`,
    ])
    await page.getByRole('button', { name: 'Organize 1', exact: true }).click()
    await expect(page.locator('.result-row.success')).toHaveCount(1)
    // Verified organize may retain the old file on a copy-only storage root.
    // The displayed result must agree with what happened on disk in either mode.
    const detail = page.locator('.result-row.success .result-detail')
    await expect(detail).toHaveText(
      /^Organized successfully(?:; original sources retained for 1 file\.)?$/,
    )
    const retained = (await detail.textContent())!.includes('original sources retained')
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await assertPlacement(
      listenarr,
      id,
      organized,
      `Chapters/MP3/${title} - ${subtitle}.m4b`,
      imported.hash,
    )
    expect(await fileExists(imported.path)).toBe(retained)
    if (retained) expect(await sha(imported.path)).toBe(imported.hash)
    // A second organize sees the persisted paths, not another subtitle suffix.
    await page.getByRole('button', { name: 'Organize Files', exact: true }).click()
    await expect(
      page.getByText('Everything already matches the current naming pattern.'),
    ).toBeVisible()

    // A file-only organize must not narrow the logical directory to Chapters/MP3.
    await naming(listenarr, 'Chapters/MP3/{Title}', '{Author}/{Title}/{Subtitle}')
    await page.reload()
    await page.getByRole('button', { name: 'Organize Files', exact: true }).click()
    await expect(page.locator('.rename-path-value--new')).toHaveText([`${title}.m4b`])
    await page.getByRole('button', { name: 'Organize 1', exact: true }).click()
    await expect(page.locator('.result-row.success')).toHaveCount(1)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await assertPlacement(listenarr, id, organized, `Chapters/MP3/${title}.m4b`, imported.hash)
  })

  test('reported optional naming patterns preserve metadata during import and browser organize', async ({
    listenarr,
    page,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    const cases = [
      {
        metadata: {
          title: '2001: A Space Odyssey',
          authors: ['Arthur C. Clarke'],
          narrators: ['Dick Hill'],
          series: 'Space Odyssey Series',
          seriesNumber: '1',
          asin: 'B002UZJGYY',
        },
        folder: '{Author}/{Series}/{SeriesNumber:00} - {Title} - {Narrator} - {Asin}',
        pattern: '{Author} - {Title} {Edition} ({Narrator}) [{Quality}]',
        relativeFolder:
          'Arthur C. Clarke/Space Odyssey Series/01 - 2001 - A Space Odyssey - Dick Hill - B002UZJGYY',
        initialFile: '2001 - A Space Odyssey.m4b',
        expectedFile: 'Arthur C. Clarke - 2001 - A Space Odyssey (Dick Hill).m4b',
      },
      {
        metadata: { title: "L'art subtil de s'en f*utre", authors: ['Mark Manson'] },
        folder: '{Author}/{Series}/{Title}',
        pattern: '{SeriesNumber:00} {Series} - {Title} - {Author}',
        relativeFolder: "Mark Manson/L'art subtil de s'en f_utre",
        initialFile: "L'art subtil de s'en f_utre.m4b",
        expectedFile: "L'art subtil de s'en f_utre - Mark Manson.m4b",
      },
    ]
    for (const item of cases) {
      // Import before changing the pattern to exercise the reported Organize workflow.
      await naming(listenarr, '{Title}', item.folder)
      const preview = await listenarr.send('POST', '/api/v1/library/preview-path', {
        metadata: item.metadata,
        destinationRoot: sourceRoot,
      })
      const expectedFolder = `${sourceRoot}/${item.relativeFolder}`
      expect(await preview.json()).toMatchObject({ fullPath: expectedFolder })
      const added = await listenarr.send('POST', '/api/v1/library/add', {
        metadata: item.metadata,
        monitored: false,
        autoSearch: false,
        destinationRoot: sourceRoot,
      })
      const {
        audiobook: { id },
      } = (await added.json()) as { audiobook: { id: number } }
      const imported = await importAndRetry(listenarr, id, expectedFolder, item.initialFile)
      await naming(listenarr, item.pattern, item.folder)
      await page.goto(`/audiobooks/${id}`)
      await page.getByRole('button', { name: 'Organize Files', exact: true }).click()
      await expect(page.locator('.rename-path-value--new')).toHaveText([item.expectedFile])
      await page.getByRole('button', { name: 'Organize 1', exact: true }).click()
      await expect(page.locator('.result-row.success')).toHaveCount(1)
      const retained = (await page
        .locator('.result-row.success .result-detail')
        .textContent())!.includes('original sources retained')
      await page.getByRole('button', { name: 'Done', exact: true }).click()
      await assertPlacement(listenarr, id, expectedFolder, item.expectedFile, imported.hash)
      expect(await fileExists(imported.path)).toBe(retained)
      await page.getByRole('button', { name: 'Organize Files', exact: true }).click()
      await expect(
        page.getByText('Everything already matches the current naming pattern.'),
      ).toBeVisible()

      // A subsequent scan can reclaim a safely retained original on copy-only
      // storage (#1298, reproduced on canary). Test retry/scan idempotency on
      // native storage separately, not by deleting a retained source.
    }
  })

  test('series-less naming remains idempotent after organize on native storage', async ({
    listenarr,
    page,
  }) => {
    const native = await createNativeLibraryFixture()
    native.mkdir('library')
    const root = native.path('library')
    await createRoot(listenarr, 'Native Placement', root, true)
    const metadata = { title: "L'art subtil de s'en f*utre", authors: ['Mark Manson'] }
    const relativeFolder = "library/Mark Manson/L'art subtil de s'en f_utre"
    const initialFile = "L'art subtil de s'en f_utre.m4b"
    const expectedFile = "L'art subtil de s'en f_utre - Mark Manson.m4b"
    const folder = native.path(relativeFolder)
    await naming(listenarr, '{Title}', '{Author}/{Series}/{Title}', root)
    const added = await listenarr.send('POST', '/api/v1/library/add', {
      metadata,
      monitored: false,
      autoSearch: false,
      destinationRoot: root,
    })
    const {
      audiobook: { id },
    } = (await added.json()) as { audiobook: { id: number } }
    const incoming = `/e2e/import/placement-native-${id}`
    await mkdir(hostPath(incoming), { recursive: true })
    await copyFile(hostPath(audioFixture), hostPath(`${incoming}/track.m4b`))
    const hash = await sha(`${incoming}/track.m4b`)
    const payload = {
      path: incoming,
      mode: 'interactive',
      action: 'copy',
      includeCompanionFiles: false,
      items: [
        { fullPath: `${incoming}/track.m4b`, relativePath: 'track.m4b', matchedAudiobookId: id },
      ],
    }
    const verifyImport = async (file: string) => {
      const response = await listenarr.send('POST', '/api/v1/library/manual-import', payload)
      expect((await response.json()).results).toEqual([
        expect.objectContaining({ success: true, destinationPath: `${folder}/${file}` }),
      ])
      const saved = await readBook(listenarr, id)
      expect(saved.basePath).toBe(folder)
      expect(saved.files.map((f) => f.path)).toEqual([`${folder}/${file}`])
      expect(native.sha(`${relativeFolder}/${file}`)).toBe(hash)
    }
    await verifyImport(initialFile)
    await naming(
      listenarr,
      '{SeriesNumber:00} {Series} - {Title} - {Author}',
      '{Author}/{Series}/{Title}',
      root,
    )
    await page.goto(`/audiobooks/${id}`)
    await page.getByRole('button', { name: 'Organize Files', exact: true }).click()
    await expect(page.locator('.rename-path-value--new')).toHaveText([expectedFile])
    await page.getByRole('button', { name: 'Organize 1', exact: true }).click()
    await expect(page.locator('.result-row.success')).toHaveCount(1)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    expect(native.exists(`${relativeFolder}/${initialFile}`)).toBe(false)
    await verifyImport(expectedFile)
    await verifyImport(expectedFile)
    await awaitScan(listenarr, id, folder)
    expect((await readBook(listenarr, id)).files.map((f) => f.path)).toEqual([
      `${folder}/${expectedFile}`,
    ])
    expect(native.sha(`${relativeFolder}/${expectedFile}`)).toBe(hash)
  })

  test('author and title folder pattern does not implicitly include series', async ({
    listenarr,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, '{Title}', '{Author}/{Title}')
    const metadata = {
      title: 'The Gunslinger',
      authors: ['Stephen King'],
      series: 'The Dark Tower',
      seriesNumber: '1',
    }
    const expected = `${sourceRoot}/Stephen King/The Gunslinger`
    const preview = await listenarr.send('POST', '/api/v1/library/preview-path', {
      metadata,
      destinationRoot: sourceRoot,
    })
    expect(await preview.json()).toMatchObject({ fullPath: expected })
    const added = await listenarr.send('POST', '/api/v1/library/add', {
      metadata,
      monitored: false,
      autoSearch: false,
      destinationRoot: sourceRoot,
    })
    const {
      audiobook: { id },
    } = (await added.json()) as { audiobook: { id: number } }
    expect((await listenarr.book(id)).basePath).toBe(expected)
    await importAndRetry(listenarr, id, expected, 'The Gunslinger.m4b')
  })

  test('successful metadata refresh preserves custom placement despite changed naming settings', async ({
    listenarr,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, 'Chapters/{Title}')
    const title = 'Before Metadata Refresh'
    const custom = `${sourceRoot}/Favorites/Metadata Refresh`
    const id = await addBook(listenarr, title, custom)
    const relative = `Chapters/${title}.m4b`
    const imported = await importAndRetry(listenarr, id, custom, relative)
    await naming(listenarr, '{Title} - {Subtitle}', '{Author}/{Title}/{Subtitle}')
    // Reuse the existing successful Audible repair fixture, not a NotFound result.
    await listenarr.send('PUT', `/api/v1/library/${id}/identifiers`, {
      identifiers: [
        { type: 'Asin', value: 'B005FRGT44', region: 'us', isPrimary: true, source: 'Manual' },
      ],
    })
    const response = await listenarr.send('POST', `/api/v1/library/${id}/rescan-metadata`)
    expect(await response.json()).toMatchObject({ audiobookId: id, asin: 'B005FRGT44' })
    const refreshed = await listenarr.book(id)
    expect(refreshed.title).toBe('Ready Player One')
    expect(refreshed.authors).toEqual(['Ernest Cline'])
    await assertPlacement(listenarr, id, custom, relative, imported.hash)
    await awaitScan(listenarr, id, custom)
    await assertPlacement(listenarr, id, custom, relative, imported.hash)
  })

  test('organize repairs a narrowed book directory without moving already correctly named audio', async ({
    page,
    listenarr,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, '{Title}')
    const title = 'Narrowed Legacy Book'
    const logical = `${sourceRoot}/${author}/${title}`
    const legacy = `${logical}/Chapters/MP3`
    const id = await addBook(listenarr, title, legacy)
    const imported = await importAndRetry(listenarr, id, legacy, `${title}.m4b`)
    await naming(listenarr, 'Chapters/MP3/{Title}')
    await page.goto(`/audiobooks/${id}`)
    await page.getByRole('button', { name: 'Organize Files', exact: true }).click()
    await expect(page.locator('.rename-path-value--new')).toHaveText([logical])
    await page.getByRole('button', { name: 'Organize 1', exact: true }).click()
    await expect(page.locator('.result-row.success')).toHaveCount(1)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await assertPlacement(listenarr, id, logical, `Chapters/MP3/${title}.m4b`, imported.hash)
  })

  test('legacy multi-file naming keeps extra directories below established placement', async ({
    listenarr,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, '{Author}/{Title}/{Title}', '')
    const settings = await listenarr.get<Record<string, unknown>>(settingsPath)
    await listenarr.send('POST', settingsPath, {
      ...settings,
      multiFileNamingPattern: '{author}/{title}/Extras/{ChapterNumber:00}',
    })
    const title = 'Legacy Multi File'
    const logical = `${sourceRoot}/${author}/${title}`
    const id = await addBook(listenarr, title, logical)
    const incoming = `/e2e/import/legacy-multi-${id}`
    await mkdir(hostPath(incoming), { recursive: true })
    const names = ['Part 01.m4b', 'Part 02.m4b']
    const destinations = ['01.m4b', '02.m4b'].map((name) => `${logical}/Extras/${name}`)
    for (const name of names)
      await copyFile(hostPath(audioFixture), hostPath(`${incoming}/${name}`))
    const hash = await sha(audioFixture)
    const payload = {
      path: incoming,
      mode: 'interactive',
      action: 'copy',
      includeCompanionFiles: false,
      items: names.map((name) => ({
        fullPath: `${incoming}/${name}`,
        relativePath: name,
        matchedAudiobookId: id,
      })),
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await listenarr.send('POST', '/api/v1/library/manual-import', payload)
      const { results } = await response.json()
      expect(results).toHaveLength(2)
      expect(results.every((result: { success: boolean }) => result.success)).toBe(true)
      expect(
        results.map((result: { destinationPath: string }) => result.destinationPath).sort(),
      ).toEqual(destinations)
      const book = await readBook(listenarr, id)
      expect(book.basePath).toBe(logical)
      expect(book.files.map((file) => file.path).sort()).toEqual(destinations)
      for (const destination of destinations) expect(await sha(destination)).toBe(hash)
    }
    await awaitScan(listenarr, id, logical)
    expect((await listenarr.book(id)).basePath).toBe(logical)
  })

  test('detail preview ignores display edits and clears an obsolete path until the real response arrives', async ({
    listenarr,
    page,
  }) => {
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, '{Title}')
    const id = await addBook(listenarr, 'Preview Before', sourceRoot + '/Preview Before')
    await seedLegacyBasePath(id, null)
    await page.goto('/audiobooks/' + id)
    await expect(page.locator('.file-path')).toContainText('Preview Before')
    let requests = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/library/preview-path')) requests++
    })
    await listenarr.send('PUT', '/api/v1/library/' + id, {
      description: 'Display-only preview edit',
    })
    await page.getByRole('button', { name: 'Refresh', exact: true }).click()
    await expect(page.locator('.description-content')).toHaveText('Display-only preview edit')
    await expect(page.locator('.file-path')).toContainText('Preview Before')
    expect(requests).toBe(0)
    let release!: () => void
    let received!: () => void
    const held = new Promise<void>((resolve) => {
      received = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/api/v1/library/preview-path', async (route) => {
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      received()
      await gate
      await route.fulfill({ response })
    })
    try {
      await listenarr.send('PUT', '/api/v1/library/' + id, {
        title: 'Preview After',
      })
      await page.getByRole('button', { name: 'Refresh', exact: true }).click()
      await held
      await expect(page.getByRole('heading', { name: 'Preview After', exact: true })).toBeVisible()
      await expect(page.locator('.file-path')).toHaveCount(0)
      release()
      await expect(page.locator('.file-path')).toContainText('Preview After')
      expect((await listenarr.book(id)).basePath ?? null).toBeNull()
    } finally {
      release()
      await page.unroute('**/api/v1/library/preview-path')
    }
  })

  test('authoritative scan initializes missing placement with its first file claim', async ({
    listenarr,
  }) => {
    test.setTimeout(120_000)
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, '{Title}')
    const title = 'First Scan Claim'
    const logical = `${sourceRoot}/${author}/${title}`
    const id = await addBook(listenarr, title, logical)
    await seedLegacyBasePath(id, null)
    const initial = await listenarr.book(id)
    expect(initial.basePath ?? null).toBeNull()
    expect(initial.files ?? []).toHaveLength(0)
    await mkdir(hostPath(logical), { recursive: true })
    const name = `${title}.m4b`
    const path = `${logical}/${name}`
    await copyFile(hostPath(audioFixture), hostPath(path))
    const hash = await sha(path)
    await awaitScan(listenarr, id, logical)
    await assertPlacement(listenarr, id, logical, name, hash)
    await restartAppOnSameRoot()
    await awaitScan(listenarr, id, logical)
    await assertPlacement(listenarr, id, logical, name, hash)
  })

  for (const phase of ['before', 'after'] as const) {
    test(`initial scan survives abrupt termination ${phase} SQLite commit`, async ({
      listenarr,
    }) => {
      test.setTimeout(150_000)
      await createRoot(listenarr, 'Placement Source', sourceRoot)
      await naming(listenarr, '{Title}')
      const title = 'Crash Recovery Book'
      const logical = `${sourceRoot}/${author}/${title}`
      const id = await addBook(listenarr, title, logical)
      await seedLegacyBasePath(id, null)
      const name = `${title}.m4b`
      const path = `${logical}/${name}`
      await mkdir(hostPath(logical), { recursive: true })
      await copyFile(hostPath(audioFixture), hostPath(path))
      const hash = await sha(path)
      const persisted = await crashDuringInitialClaim(id, phase, () =>
        listenarr.send('POST', `/api/v1/library/${id}/scan`, { path: logical }),
      )
      expect(persisted).toEqual(
        phase === 'before' ? { basePath: null, paths: [] } : { basePath: logical, paths: [path] },
      )
      expect(await sha(path)).toBe(hash)
      for (let attempt = 0; attempt < 2; attempt++) {
        await awaitScan(listenarr, id, logical)
        await assertPlacement(listenarr, id, logical, name, hash)
      }
    })
  }

  test('legacy placement requires repair before import or physical move', async ({ listenarr }) => {
    test.setTimeout(120_000)
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await naming(listenarr, '{Title}')
    const title = 'Legacy Repair Book'
    const logical = `${sourceRoot}/${author}/${title}`
    const id = await addBook(listenarr, title, logical)
    const imported = await importAndRetry(listenarr, id, logical, `${title}.m4b`)
    await seedLegacyBasePath(id, null)
    expect((await listenarr.book(id)).basePath ?? null).toBeNull()
    const blocked = await listenarr.send('POST', '/api/v1/library/manual-import', {
      path: logical,
      mode: 'interactive',
      action: 'copy',
      items: [{ fullPath: imported.path, matchedAudiobookId: id }],
    })
    const { results } = await blocked.json()
    expect(results).toHaveLength(1)
    expect(results[0].success).toBe(false)
    expect(JSON.stringify(results[0])).toContain('repair its placement')
    expect(await sha(imported.path)).toBe(imported.hash)
    expect((await listenarr.book(id)).basePath ?? null).toBeNull()
    await awaitScan(listenarr, id, logical)
    await assertPlacement(listenarr, id, logical, `${title}.m4b`, imported.hash)
    await seedLegacyBasePath(id, 'relative-book')
    const rejected = await listenarr.send(
      'POST',
      `/api/v1/library/${id}/move`,
      {
        destinationPath: `${sourceRoot}/Unsafe Move`,
        moveFiles: true,
        deleteEmptySource: false,
      },
      400,
    )
    expect(await rejected.json()).toMatchObject({ code: 'move_placement_invalid' })
    const unchanged = await listenarr.book(id)
    expect(unchanged.basePath).toBe('relative-book')
    expect(unchanged.files?.map((f) => f.path)).toEqual([imported.path])
    expect(await sha(imported.path)).toBe(imported.hash)
    expect(await fileExists(`${sourceRoot}/Unsafe Move`)).toBe(false)
  })

  test('empty and populated flat books retain shared placement and move only their own nested files', async ({
    listenarr,
  }) => {
    test.setTimeout(120_000)
    await createRoot(listenarr, 'Placement Source', sourceRoot)
    await createRoot(listenarr, 'Placement Target', targetRoot)
    await naming(listenarr, 'Chapters/{Title}')
    const first = await addBook(listenarr, 'Flat One', sourceRoot)
    const one = await importAndRetry(listenarr, first, sourceRoot, 'Chapters/Flat One.m4b')
    // Different logical placements can share a physical directory. The add API
    // deliberately rejects identical logical destinations for new records.
    await naming(listenarr, '{Title}')
    const secondBase = `${sourceRoot}/Chapters`
    const second = await addBook(listenarr, 'Flat Two', secondBase)
    const two = await importAndRetry(listenarr, second, secondBase, 'Flat Two.m4b')
    // Legacy databases can contain identical BasePaths even though the add
    // API no longer allows creating them.
    await seedLegacyBasePath(second, sourceRoot)
    await assertPlacement(listenarr, second, sourceRoot, 'Chapters/Flat Two.m4b', two.hash)
    const sentinel = `${sourceRoot}/Chapters/owner-notes.txt`
    await writeFile(hostPath(sentinel), 'unrelated owner content')
    const bulk = await listenarr.send('POST', '/api/v1/library/bulk-update', {
      ids: [first],
      updates: {},
      pathChange: { mode: 'Physical', destinationRootOrPath: targetRoot, deleteEmptySource: false },
    })
    const { results } = await bulk.json()
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ id: first, success: true, resolvedDestination: targetRoot })
    await awaitMove(listenarr, results[0].moveJobId, targetRoot)
    await assertMoveScans(listenarr, first, `${targetRoot}/Chapters`)
    await assertPlacement(listenarr, first, targetRoot, 'Chapters/Flat One.m4b', one.hash)
    await assertPlacement(listenarr, second, sourceRoot, 'Chapters/Flat Two.m4b', two.hash)
    expect(await fileExists(`${targetRoot}/Chapters/Flat Two.m4b`)).toBe(false)
    expect(await fileExists(`${targetRoot}/Chapters/owner-notes.txt`)).toBe(false)
    const destination = `${targetRoot}/Explicit Book`
    const response = await listenarr.send('POST', `/api/v1/library/${first}/move`, {
      sourcePath: targetRoot,
      destinationPath: destination,
      moveFiles: true,
      deleteEmptySource: false,
    })
    await awaitMove(listenarr, (await response.json()).jobId, destination)
    await assertMoveScans(listenarr, first, `${destination}/Chapters`)
    await assertPlacement(listenarr, first, destination, 'Chapters/Flat One.m4b', one.hash)
    await assertPlacement(listenarr, second, sourceRoot, 'Chapters/Flat Two.m4b', two.hash)
    expect(await readFile(hostPath(sentinel), 'utf8')).toBe('unrelated owner content')
    expect(await fileExists(`${destination}/Chapters/owner-notes.txt`)).toBe(false)
  })

  test('large library relocation preserves 100 books and their companion ownership @performance', async ({
    listenarr,
  }) => {
    test.skip(
      process.env.LISTENARR_E2E_LARGE_LIBRARY !== '1',
      'Opt-in large-library release validation',
    )
    test.setTimeout(600_000)
    const native = await createNativeLibraryFixture()
    const sourceRoot = native.path('source')
    const relocatedRoot = native.path('relocated')
    native.mkdir('source')
    native.mkdir('relocated')
    const source = await createRoot(listenarr, 'Placement Source', sourceRoot, true)
    await naming(listenarr, '{Title}', '{Author}/{Title}', sourceRoot)
    const fixtureHash = await sha(audioFixture)
    const incoming = '/e2e/import/placement-scale'
    await mkdir(hostPath(incoming), { recursive: true })
    const books: { id: number; title: string; relative: string; incoming: string }[] = []
    for (let index = 0; index < 100; index++) {
      const title = `Scale Book ${String(index).padStart(3, '0')}`
      const relative = `${author}/${title}`
      const id = await addBook(listenarr, title, `${sourceRoot}/${relative}`, sourceRoot)
      const sourceFile = `${incoming}/${title}.m4b`
      await copyFile(hostPath(audioFixture), hostPath(sourceFile))
      books.push({ id, title, relative, incoming: sourceFile })
    }
    for (let offset = 0; offset < books.length; offset += 10) {
      const batch = books.slice(offset, offset + 10)
      const response = await listenarr.send('POST', '/api/v1/library/manual-import', {
        path: incoming,
        mode: 'interactive',
        action: 'copy',
        includeCompanionFiles: false,
        items: batch.map((book) => ({
          fullPath: book.incoming,
          relativePath: posix.basename(book.incoming),
          matchedAudiobookId: book.id,
        })),
      })
      const { results } = await response.json()
      expect(results).toHaveLength(batch.length)
      expect(results.every((result: { success: boolean }) => result.success)).toBe(true)
      for (const book of batch) {
        const folder = `${sourceRoot}/${book.relative}`
        const saved = await readBook(listenarr, book.id)
        expect(saved.basePath).toBe(folder)
        expect(saved.files.map((f) => f.path)).toEqual([`${folder}/${book.title}.m4b`])
        expect(native.sha(`source/${book.relative}/${book.title}.m4b`)).toBe(fixtureHash)
        native.write(`source/${book.relative}/notes.txt`, `notes for ${book.title}`)
      }
    }
    native.mkdir('source/Unrelated')
    native.copyAudio(audioFixture, 'source/Unrelated/stray.m4b')
    const start = performance.now()
    const response = await listenarr.send('POST', `/api/v1/rootfolders/${source.id}/path-changes`, {
      targetPath: relocatedRoot,
      mode: 'relocate',
      deleteEmptySource: false,
      desiredName: 'Placement Relocated',
      desiredIsDefault: false,
      targetCaseSensitivityMode: source.caseSensitivityMode,
      expectedCurrentPath: sourceRoot,
    })
    const { relocationId } = (await response.json()) as Relocation
    console.log(`100-book relocation planning: ${Math.round(performance.now() - start)} ms`)
    let state: Relocation | undefined
    await expect
      .poll(
        async () => {
          state = await listenarr.get<Relocation>(`/api/v1/rootfolder-relocations/${relocationId}`)
          return state.status
        },
        { timeout: 360_000 },
      )
      .toMatch(/^(Completed|Failed|NeedsAttention)$/i)
    expect(state).toMatchObject({ status: 'Completed', completedJobs: books.length })
    console.log(
      `100-book relocation including execution: ${Math.round(performance.now() - start)} ms`,
    )
    for (const book of books) {
      const folder = `${relocatedRoot}/${book.relative}`
      const saved = await readBook(listenarr, book.id)
      expect(saved.basePath).toBe(folder)
      expect(saved.files.map((f) => f.path)).toEqual([`${folder}/${book.title}.m4b`])
      expect(native.sha(`relocated/${book.relative}/${book.title}.m4b`)).toBe(fixtureHash)
      expect(native.read(`relocated/${book.relative}/notes.txt`)).toBe(`notes for ${book.title}`)
    }
    expect(native.sha('source/Unrelated/stray.m4b')).toBe(fixtureHash)
    expect(native.exists('relocated/Unrelated/stray.m4b')).toBe(false)
  })

  test('individual, bulk and root moves preserve nested layouts and unrelated content', async ({
    listenarr,
  }) => {
    const source = await createRoot(listenarr, 'Placement Source', sourceRoot)
    const target = await createRoot(listenarr, 'Placement Target', targetRoot)
    await naming(listenarr, 'Chapters/MP3/{Title}')
    const firstTitle = 'Chapter Book'
    const firstBase = `${sourceRoot}/Favorites/Custom Chapters`
    const first = await addBook(listenarr, firstTitle, firstBase)
    const firstRelative = `Chapters/MP3/${firstTitle}.m4b`
    const firstAudio = await importAndRetry(listenarr, first, firstBase, firstRelative)
    await awaitScan(listenarr, first, firstBase)
    await assertPlacement(listenarr, first, firstBase, firstRelative, firstAudio.hash)
    await awaitScan(listenarr, first, `${firstBase}/Chapters/MP3`)
    await assertPlacement(listenarr, first, firstBase, firstRelative, firstAudio.hash)
    await naming(listenarr, 'Disc 01/{Title}')
    const secondTitle = 'Disc Book'
    const secondBase = `${sourceRoot}/${author}/${secondTitle}`
    const second = await addBook(listenarr, secondTitle, secondBase)
    const secondRelative = `Disc 01/${secondTitle}.m4b`
    const secondAudio = await importAndRetry(listenarr, second, secondBase, secondRelative)

    // An untracked sibling outside the physical manifest must never follow the move.
    const unrelated = `${firstBase}/Unrelated/stray.m4b`
    await mkdir(hostPath(posix.dirname(unrelated)), { recursive: true })
    await copyFile(hostPath(audioFixture), hostPath(unrelated))
    const unrelatedHash = await sha(unrelated)
    const firstDestination = `${targetRoot}/Chosen/Chapter Book`
    const response = await listenarr.send('POST', `/api/v1/library/${first}/move`, {
      sourcePath: firstBase,
      destinationPath: firstDestination,
      moveFiles: true,
      deleteEmptySource: false,
    })
    await awaitMove(listenarr, (await response.json()).jobId, firstDestination)
    await assertPlacement(listenarr, first, firstDestination, firstRelative, firstAudio.hash)
    expect(await sha(unrelated)).toBe(unrelatedHash)
    expect(await fileExists(`${firstDestination}/Unrelated/stray.m4b`)).toBe(false)

    const secondDestination = `${targetRoot}/${author}/${secondTitle}`
    const bulk = await listenarr.send('POST', '/api/v1/library/bulk-update', {
      ids: [second],
      updates: {},
      pathChange: { mode: 'Physical', destinationRootOrPath: targetRoot, deleteEmptySource: false },
    })
    const { results } = await bulk.json()
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      id: second,
      success: true,
      resolvedDestination: secondDestination,
    })
    await awaitMove(listenarr, results[0].moveJobId, secondDestination)
    await assertPlacement(listenarr, second, secondDestination, secondRelative, secondAudio.hash)

    await mkdir(hostPath(relocatedRoot), { recursive: true })
    const relocation = await listenarr.send(
      'POST',
      `/api/v1/rootfolders/${target.id}/path-changes`,
      {
        targetPath: relocatedRoot,
        mode: 'relocate',
        deleteEmptySource: false,
        desiredName: 'Placement Relocated',
        desiredIsDefault: false,
        targetCaseSensitivityMode: source.caseSensitivityMode,
        expectedCurrentPath: targetRoot,
      },
    )
    const { relocationId } = (await relocation.json()) as Relocation
    let state: Relocation | undefined
    await expect
      .poll(
        async () => {
          state = await listenarr.get<Relocation>(`/api/v1/rootfolder-relocations/${relocationId}`)
          return state.status
        },
        { timeout: 60_000 },
      )
      .toMatch(/^(Completed|Failed|NeedsAttention)$/i)
    expect(state).toMatchObject({ status: 'Completed', completedJobs: 2 })
    await assertPlacement(
      listenarr,
      first,
      `${relocatedRoot}/Chosen/Chapter Book`,
      firstRelative,
      firstAudio.hash,
    )
    await assertPlacement(
      listenarr,
      second,
      `${relocatedRoot}/${author}/${secondTitle}`,
      secondRelative,
      secondAudio.hash,
    )
    await assertMoveScans(listenarr, first, `${relocatedRoot}/Chosen/Chapter Book/Chapters/MP3`)
    await assertMoveScans(listenarr, second, `${relocatedRoot}/${author}/${secondTitle}/Disc 01`)
    expect(await sha(unrelated)).toBe(unrelatedHash)
    expect(await fileExists(`${relocatedRoot}/Chosen/Chapter Book/Unrelated/stray.m4b`)).toBe(false)
    // Reopen the same database and storage after relocation, then retry the
    // original import under different folder settings. The new placement wins.
    await restartAppOnSameRoot()
    await naming(listenarr, 'Chapters/MP3/{Title}', '{Author}/{Title}/{Subtitle}')
    const finalBase = `${relocatedRoot}/Chosen/Chapter Book`
    await awaitScan(listenarr, first, finalBase)
    const retried = await importAndRetry(listenarr, first, finalBase, firstRelative)
    expect(retried.hash).toBe(firstAudio.hash)
    await assertPlacement(listenarr, first, finalBase, firstRelative, firstAudio.hash)
    await assertPlacement(
      listenarr,
      second,
      `${relocatedRoot}/${author}/${secondTitle}`,
      secondRelative,
      secondAudio.hash,
    )
  })
})
