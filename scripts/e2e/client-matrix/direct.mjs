// Explicitly opt-in: fetches two small public-domain audio files from Internet Archive.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import {
  availablePort,
  ensureImages,
  removeImages,
  repositoryRoot,
  startListenarrStack,
} from '../../lib/listenarr-stack.mjs'

const { values } = parseArgs({
  options: {
    action: { type: 'string', default: 'all' },
    count: { type: 'string', default: 'all' },
  },
})
assert.ok(['all', 'copy', 'move'].includes(values.action))
assert.ok(['all', '1', '2'].includes(values.count))
const actions = values.action === 'all' ? ['copy', 'move'] : [values.action]
const counts = values.count === 'all' ? [1, 2] : [Number(values.count)]
const tag = randomUUID()
const appImage = process.env.MATRIX_APP_IMAGE || `listenarr-direct:${tag}`
const hostImage = process.env.MATRIX_IMAGE || `listenarr-direct-host:${tag}`
assert.equal(Boolean(process.env.MATRIX_APP_IMAGE), Boolean(process.env.MATRIX_IMAGE))
const ownsImages = !process.env.MATRIX_IMAGE
const exec = promisify(execFile)
const docker = (...args) => exec('docker', args, { timeout: 30000 })
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Archive metadata: https://archive.org/metadata/psalm_of_life_1902.poem_librivox
const artifacts = [
  { name: '01.mp3', size: 932150, sha1: 'ecc7cfd507895f4fb9346b61bd4dcba7dfffde79' },
  { name: '02.mp3', size: 1163721, sha1: 'f15edfd70ad9944b7fead32c347d72a57fd75373' },
]

async function run(action, count) {
  const stack = await startListenarrStack({
    name: 'listenarr-public-direct',
    apiPort: await availablePort(),
    appImage,
    hostImage,
    seedFile: join(repositoryRoot, 'scripts/e2e/seed-library.json'),
    rootFolders: [{ name: 'E2E Library', path: '/e2e/library', isDefault: true }],
    environment: {
      LISTENARR_E2E_PUBLIC_DIRECT: '1',
      LISTENARR_E2E_IMPORT_MATRIX: '1',
      LISTENARR_DISABLE_HOSTED_SERVICES: 'false',
    },
    generateFixtures: (dir) => mkdir(join(dir, 'library'), { recursive: true }),
  })
  async function api(method, path, body) {
    const headers = { 'Content-Type': 'application/json' }
    if (method !== 'GET') {
      const tokenResponse = await fetch(stack.apiUrl + '/api/v1/antiforgery/token', {
        signal: AbortSignal.timeout(10000),
      })
      assert.ok(tokenResponse.ok)
      const { token } = await tokenResponse.json()
      headers.Cookie = tokenResponse.headers
        .getSetCookie()
        .map((c) => c.split(';', 1)[0])
        .join('; ')
      headers['X-XSRF-TOKEN'] = token
    }
    const response = await fetch(stack.apiUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
    const content = await response.text()
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${content}`)
    return content ? JSON.parse(content) : null
  }
  const post = (path, body) => api('POST', path, body)
  const get = (path) => api('GET', path)
  try {
    const settings = await get('/api/v1/configuration/settings')
    await post('/api/v1/configuration/settings', {
      ...settings,
      outputPath: '/e2e/library',
      folderNamingPattern: '{Author}/{Title}',
      fileNamingPattern: 'Chapters/{Title} - {Subtitle}',
      multiFileNamingPattern: 'Chapters/{Title} - {Subtitle} - {ChapterNumber:00}',
      completedFileAction: action,
    })
    const profile = await post('/api/v1/qualityprofile', {
      name: 'Public MP3',
      preferredFormats: ['mp3'],
      qualities: [],
      isDefault: false,
    })
    const destination = '/e2e/library/Custom/Public Direct'
    const { audiobook } = await post('/api/v1/library/add', {
      metadata: {
        title: 'Public Direct E2E',
        subtitle: 'Separate Subtitle',
        authors: ['Henry Wadsworth Longfellow'],
        language: 'English',
      },
      qualityProfileId: profile.id,
      monitored: false,
      autoSearch: false,
      destinationPath: destination,
      destinationRoot: '/e2e/library',
    })
    const { downloadReference } = await post(`/api/v1/test/downloads/direct-reference/${count}`)
    const { downloadId } = await post('/api/v1/download/send', {
      audiobookId: audiobook.id,
      downloadReference,
    })
    assert.ok(downloadId)
    const deadline = Date.now() + 240000
    let download
    while (Date.now() < deadline) {
      download = await get(`/api/v1/downloads/${downloadId}`)
      if (download.status === 'Moved') break
      if (['Failed', 'ImportBlocked'].includes(download.status))
        throw new Error(JSON.stringify(download))
      await delay(2000)
    }
    assert.equal(
      download?.status,
      'Moved',
      'Direct download should transfer and import automatically',
    )
    const expected = artifacts.slice(0, count).map((artifact, i) => ({
      ...artifact,
      path: `${destination}/Chapters/Public Direct E2E - Separate Subtitle${count === 2 ? ' - 0' + (i + 1) : ''}.mp3`,
    }))
    const total = expected.reduce((sum, f) => sum + f.size, 0)
    assert.equal(download.downloadedSize, total)
    const checksums = []
    for (let observation = 0; observation < 2; observation++) {
      if (observation) await delay(20000)
      const book = await get(`/api/v1/library/${audiobook.id}`)
      assert.equal(book.basePath, destination)
      assert.deepEqual(book.files.map((f) => f.path).sort(), expected.map((f) => f.path).sort())
      for (const file of expected) {
        const { stdout: sha1 } = await docker('exec', stack.containerName, 'sha1sum', file.path)
        assert.equal(sha1.split(/\s+/)[0], file.sha1)
        const { stdout: size } = await docker(
          'exec',
          stack.containerName,
          'stat',
          '-c',
          '%s',
          file.path,
        )
        assert.equal(Number(size.trim()), file.size)
        if (!observation) {
          const { stdout: sha256 } = await docker(
            'exec',
            stack.containerName,
            'sha256sum',
            file.path,
          )
          checksums.push(sha256.split(/\s+/)[0])
        }
      }
      const jobs = await get(`/api/v1/test/downloads/${downloadId}/jobs`)
      assert.equal(jobs.length, 1)
      assert.equal(jobs[0].status, 'Completed')
      assert.equal(jobs[0].filesImported, true)
      assert.equal(jobs[0].clientMarkedImported, true)
      const { history } = await get(`/api/v1/history?audiobookId=${audiobook.id}&limit=100`)
      assert.equal(
        history.filter(
          (row) =>
            row.eventType === 'Imported' &&
            row.downloadId?.toUpperCase() === downloadId.toUpperCase(),
        ).length,
        1,
      )
    }
    const staging = `/app/config/downloads/direct/${downloadId}`
    for (const file of expected) {
      if (action === 'copy') {
        const { stdout } = await docker(
          'exec',
          stack.containerName,
          'sha1sum',
          `${staging}/${file.name}`,
        )
        assert.equal(stdout.split(/\s+/)[0], file.sha1)
      } else {
        await docker('exec', stack.containerName, 'test', '!', '-e', `${staging}/${file.name}`)
      }
      await docker(
        'exec',
        stack.containerName,
        'test',
        '!',
        '-e',
        `${staging}/${file.name}.partial`,
      )
    }
    console.log('PASS', JSON.stringify({ action, count, total, checksums, downloadId }))
  } catch (error) {
    console.error('FAIL', action, count, error.message)
    const { stdout, stderr } = await docker('logs', '--tail', '60', stack.containerName)
    console.error(stdout, stderr)
    throw error
  } finally {
    await stack.dispose()
  }
}

try {
  if (ownsImages) await ensureImages({ appImage, hostImage })
  for (const action of actions) for (const count of counts) await run(action, count)
} finally {
  if (ownsImages) await removeImages(appImage, hostImage)
}
