import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  availablePort,
  repositoryRoot,
  startListenarrStack,
  waitFor,
} from '../../lib/listenarr-stack.mjs'
import { ensureClientImage } from '../../lib/e2e-client-images.mjs'
import { clientImages as imageByType, fixtureImage, planMatrix } from './plan.mjs'
import { startClient } from './clients.mjs'

const exec = promisify(execFile)
const docker = (...args) => exec('docker', args, { timeout: 120000 })
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const payload = Buffer.alloc(262144)
payload.write('RIFF', 0)
payload.writeUInt32LE(payload.length - 8, 4)
payload.write('WAVEfmt ', 8)
payload.writeUInt32LE(16, 16)
payload.writeUInt16LE(1, 20)
payload.writeUInt16LE(1, 22)
payload.writeUInt32LE(8000, 24)
payload.writeUInt32LE(16000, 28)
payload.writeUInt16LE(2, 32)
payload.writeUInt16LE(16, 34)
payload.write('data', 36)
payload.writeUInt32LE(payload.length - 44, 40)
const payloads = [Buffer.from(payload), Buffer.from(payload)]
payloads[1].fill(1, 44)
const hosted = process.env.MATRIX_HOSTED === '1'
const seedLimit = process.env.MATRIX_SEED_LIMIT === '1'
const cleanupPolicy = process.env.MATRIX_CLEANUP || 'none'
const action = process.env.MATRIX_ACTION || 'hardlink/copy'
const crossVolume = process.env.MATRIX_CROSS_VOLUME === '1'
const crashPhase = process.env.MATRIX_CRASH_PHASE || 'none'
const libraryRoot = crossVolume ? '/e2e-native/library' : '/e2e/library'
const [type, ...extraArgs] = process.argv.slice(2)
assert.ok(
  Object.hasOwn(imageByType, type) && !extraArgs.length,
  'Select exactly one supported client',
)
assert.equal(
  planMatrix({
    client: type,
    phase: crashPhase,
    volume: crossVolume ? 'cross' : 'same',
    hosted,
    cleanup: cleanupPolicy,
    action,
    seedLimit,
  }).length,
  1,
)
const expectRetainedSource = action !== 'move'
// These adapters cannot currently prove release of client-owned completed
// payloads. The safety assertion is retention, not successful removal.
const cleanupBlocked = cleanupPolicy !== 'none' && ['deluge', 'sabnzbd'].includes(type)
const expectRemoval = cleanupPolicy !== 'none' && !cleanupBlocked
assert.ok(
  process.env.MATRIX_APP_IMAGE && process.env.MATRIX_IMAGE,
  'Run the matrix entry point to build images',
)
await ensureClientImage(imageByType[type])
await ensureClientImage(fixtureImage)
const bstr = (value) => {
  const b = Buffer.from(value)
  return Buffer.concat([Buffer.from(`${b.length}:`), b])
}
function torrent() {
  const pieces = []
  for (const bytes of payloads)
    for (let i = 0; i < bytes.length; i += 16384)
      pieces.push(
        createHash('sha1')
          .update(bytes.subarray(i, i + 16384))
          .digest(),
      )
  return Buffer.concat([
    Buffer.from(
      `d4:infod5:filesld6:lengthi${payload.length}e4:pathl6:01.waveed6:lengthi${payload.length}e4:pathl6:02.waveee4:name6:Bundle12:piece lengthi16384e6:pieces`,
    ),
    bstr(Buffer.concat(pieces)),
    Buffer.from('7:privatei1ee8:url-list'),
    bstr('http://127.0.0.1:18080/torrent/'),
    Buffer.from('e'),
  ])
}
async function until(fn, label, timeout = 60000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e.message
    }
    await delay(1000)
  }
  throw new Error(`${label}: ${JSON.stringify(last)}`)
}
const stack = await startListenarrStack({
  name: 'listenarr-client-matrix',
  apiPort: await availablePort(),
  appImage: process.env.MATRIX_APP_IMAGE,
  hostImage: process.env.MATRIX_IMAGE,
  seedFile: join(repositoryRoot, 'scripts/e2e/seed-library.json'),
  rootFolders: [{ name: 'E2E Library', path: '/e2e/library', isDefault: true }],
  environment: {
    LISTENARR_E2E_QBITTORRENT: '1',
    LISTENARR_E2E_IMPORT_MATRIX: '1',
    ...(hosted
      ? { LISTENARR_DISABLE_HOSTED_SERVICES: 'false', LISTENARR_LOG_LEVEL: 'Information' }
      : {}),
  },
  dockerRunArguments: ['--dns', '127.0.0.1'],
  generateFixtures: async (dir) => {
    for (const path of ['library', 'matrix', ...Object.keys(imageByType)])
      await mkdir(join(dir, path), { recursive: true })
    for (let i = 0; i < 2; i++) await writeFile(join(dir, 'matrix', `0${i + 1}.wav`), payloads[i])
    await writeFile(join(dir, 'matrix', 'bundle.torrent'), torrent())
  },
})
const api = async (method, path, body) => {
  const headers = { 'Content-Type': 'application/json' }
  if (method !== 'GET') {
    const r = await fetch(stack.apiUrl + '/api/v1/antiforgery/token', {
      signal: AbortSignal.timeout(10000),
    })
    assert.ok(r.ok, 'Antiforgery token request failed')
    const { token } = await r.json()
    headers.Cookie = r.headers
      .getSetCookie()
      .map((c) => c.split(';', 1)[0])
      .join('; ')
    headers['X-XSRF-TOKEN'] = token
  }
  const r = await fetch(stack.apiUrl + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(90000),
  })
  const t = await r.text()
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${t}`)
  return t ? JSON.parse(t) : null
}
const post = (path, body) => api('POST', path, body),
  get = (path) => api('GET', path)
const results = []
const newsName = `${stack.containerName}-news`
try {
  if (crossVolume) {
    await docker('exec', '--user', '0', stack.containerName, 'mkdir', '-p', libraryRoot)
    await docker(
      'exec',
      '--user',
      '0',
      stack.containerName,
      'chown',
      `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
      libraryRoot,
    )
    await post('/api/v1/rootfolders', {
      name: 'Native library',
      path: libraryRoot,
      isDefault: false,
      caseSensitivityMode: 1,
    })
  }
  const profile = await post('/api/v1/qualityprofile', {
    name: 'Matrix WAV',
    preferredFormats: ['wav'],
    qualities: [],
    isDefault: false,
  })
  const settings = await get('/api/v1/configuration/settings')
  await post('/api/v1/configuration/settings', {
    ...settings,
    outputPath: '/e2e/library',
    folderNamingPattern: '{Author}/{Title}',
    fileNamingPattern: 'Chapters/{Title} - {Subtitle}',
    multiFileNamingPattern: 'Chapters/{Title} - {Subtitle} - {ChapterNumber:00}',
    completedFileAction: action,
  })
  assert.equal((await get('/api/v1/configuration/settings')).completedFileAction, action)
  await docker(
    'run',
    '--detach',
    '--pull=never',
    '--name',
    newsName,
    '--network',
    `container:${stack.containerName}`,
    '--volume',
    `${stack.filesystemDirectory}:/fixtures:ro`,
    '--volume',
    `${join(repositoryRoot, 'scripts/e2e/client-matrix/fixture.py')}:/fixture.py:ro`,
    fixtureImage,
    'python',
    '-u',
    '/fixture.py',
  )
  await until(async () => {
    const { stdout } = await docker('logs', newsName)
    return stdout.includes('NNTP and NZB fixture ready')
  }, 'fixture ready')
  {
    const clientName = `${stack.containerName}-${type}`
    const local = join(stack.filesystemDirectory, type)
    const remote = '/downloads'
    const title = `Matrix ${type}`
    try {
      const { client, inspect, usenet, sab, releaseSource, setSeedRatioLimit } = await startClient({
        stack,
        type,
        image: imageByType[type],
        local,
        remote,
        clientName,
        title,
        docker,
        until,
      })
      client.removeCompletedDownloads = cleanupPolicy
      assert.equal((await post('/api/v1/download-clients/test', client)).success, true)
      await post('/api/v1/download-clients', client)
      await post('/api/v1/remotepathmappings', {
        downloadClientId: client.id,
        remotePath: remote,
        localPath: `/e2e/${type}`,
      })
      const destination = `${libraryRoot}/Custom/${type}`
      const { audiobook } = await post('/api/v1/library/add', {
        metadata: {
          title,
          subtitle: 'Separate Subtitle',
          authors: ['Matrix Author'],
          language: 'English',
        },
        qualityProfileId: profile.id,
        monitored: false,
        autoSearch: false,
        destinationPath: destination,
        destinationRoot: libraryRoot,
      })
      assert.equal((await get(`/api/v1/library/${audiobook.id}`)).basePath, destination)
      const { downloadReference } = await post(`/api/v1/test/downloads/matrix-reference/${type}`)
      const { downloadId } = await post('/api/v1/download/send', {
        audiobookId: audiobook.id,
        downloadClientId: client.id,
        downloadReference,
      })
      assert.ok(downloadId)
      // Imported history stores an uppercase download identifier, whereas the
      // operational download API returns the original UUID spelling.
      const readHistory = async () => {
        const { history } = await get(`/api/v1/history?audiobookId=${audiobook.id}&limit=100`)
        return history.filter((row) => row.downloadId?.toUpperCase() === downloadId.toUpperCase())
      }
      const completed = await until(
        async () => {
          const rows = await inspect()
          const row = rows[0]
          return rows.length === 1 &&
            (usenet
              ? sab
                ? row.status === 'Completed'
                : String(row.Status).startsWith('SUCCESS/')
              : type === 'qbittorrent'
                ? row.progress === 1
                : type === 'deluge'
                  ? row.state === 'Seeding'
                  : row.percentDone === 1)
            ? row
            : false
        },
        `${type} actual download complete`,
        120000,
      )
      assert.ok(completed)
      console.log(type, 'client completed transfer')
      if (crashPhase !== 'none') {
        const marker = join(stack.configDirectory, 'e2e-import-crash')
        await writeFile(marker, `${downloadId}:${crashPhase}`)
        // The HTTP request is severed by process death; the marker and persisted
        // job state, not the transport failure alone, prove the intended crash.
        await assert.rejects(post('/api/v1/test/downloads/process'))
        const observed = (
          await readFile(join(stack.configDirectory, 'e2e-import-crash-observed'), 'utf8')
        ).trim()
        const [jobId, phase] = observed.split(':')
        assert.equal(phase, crashPhase)
        // Restart only the killed application process, not its container/network
        // namespace. The real download clients must remain connected and seeding.
        await until(async () => {
          await docker('exec', stack.containerName, 'test', '-f', '/run/listenarr-host.stopped')
          return true
        }, 'application exited at import checkpoint')
        await docker('kill', '--signal', 'USR2', stack.containerName)
        await waitFor(
          `${stack.apiUrl}/api/v1/system/ready`,
          'application restart after interrupted import',
        )
        const jobs = await get(`/api/v1/test/downloads/${downloadId}/jobs`)
        assert.equal(jobs.length, 1)
        assert.equal(jobs[0].id, jobId)
        assert.equal(jobs[0].status, 'Pending')
        assert.equal(jobs[0].filesImported, crashPhase === 'after')
        assert.equal(jobs[0].clientMarkedImported, false)
      }
      const jobsPath = `/api/v1/test/downloads/${downloadId}/jobs`
      const status = await until(
        async () => {
          if (hosted) {
            const jobs = await get(jobsPath)
            const job = jobs.find((row) => ['Completed', 'Failed'].includes(row.status))
            return job ? { status: job.status === 'Completed' ? 'Moved' : 'Failed' } : false
          }
          await post('/api/v1/test/downloads/process')
          const d = await get(`/api/v1/downloads/${downloadId}`)
          return ['Moved', 'Failed', 'ImportBlocked'].includes(d.status) ? d : false
        },
        `${type} import moved`,
        hosted ? 180000 : 90000,
      )
      if (status.status !== 'Moved') {
        const jobs = await get(`/api/v1/test/downloads/${downloadId}/jobs`)
        throw new Error(`Import ended in ${status.status}: ${JSON.stringify(jobs)}`)
      }
      const expected = payloads.map((bytes, i) => ({
        path: `${destination}/Chapters/${title} - Separate Subtitle - 0${i + 1}.wav`,
        sha256: hash(bytes),
      }))
      if (hosted && cleanupPolicy !== 'none' && releaseSource) {
        // Observe a full default cleanup polling interval with client ownership
        // intact before explicitly stopping the real torrent.
        await delay(40000)
        assert.equal((await inspect()).length, 1, 'Active torrent must not be removed')
        assert.equal((await get(`/api/v1/downloads/${downloadId}`)).status, 'Moved')
        assert.equal(
          (await readHistory()).filter((row) => row.eventType === 'CleanupRequested').length,
          0,
        )
        for (const f of expected) {
          const { stdout } = await docker('exec', stack.containerName, 'sha256sum', f.path)
          assert.equal(stdout.split(/\s+/)[0], f.sha256)
        }
        if (seedLimit) await setSeedRatioLimit(2)
        await releaseSource()
        if (seedLimit) {
          // Stopping a torrent is not proof its configured seed goal is met.
          // Keep the real nonzero ratio limit in force for a cleanup cycle.
          await delay(40000)
          const rows = await inspect()
          assert.equal(rows.length, 1, 'Stopped torrent below its seed limit must not be removed')
          if (type === 'qbittorrent') {
            assert.ok(['stoppedUP', 'pausedUP'].includes(rows[0].state))
            assert.equal(rows[0].ratio_limit, -2)
            assert.equal(rows[0].max_ratio, 2)
            assert.ok(rows[0].ratio < 2)
          } else {
            assert.equal(rows[0].status, 0)
            assert.equal(rows[0].seedRatioMode, 1)
            assert.equal(rows[0].seedRatioLimit, 2)
            assert.ok(rows[0].uploadRatio < 2)
          }
          assert.equal((await get(`/api/v1/downloads/${downloadId}`)).status, 'Moved')
          assert.equal(
            (await readHistory()).filter((row) => row.eventType === 'CleanupRequested').length,
            0,
          )
          // Explicitly clear the limit to test eligibility transition; this is
          // not a claim that the fixture naturally uploaded twice its size.
          await setSeedRatioLimit(null)
        }
      }
      if (hosted && expectRemoval) {
        await until(
          async () => {
            const rows = await inspect()
            const history = await readHistory()
            return (
              rows.length === 0 &&
              history.filter((row) => row.eventType === 'CleanupSucceeded').length === 1
            )
          },
          'hosted cleanup removed client record with durable history',
          180000,
        )
      }
      for (let i = 0; i < 3; i++) {
        if (i) {
          if (hosted) await delay(20000)
          else await post('/api/v1/test/downloads/process')
        }
        const book = await get(`/api/v1/library/${audiobook.id}`)
        assert.equal(book.basePath, destination)
        assert.equal(book.files.length, 2)
        assert.deepEqual(book.files.map((f) => f.path).sort(), expected.map((f) => f.path).sort())
        for (const f of expected) {
          const { stdout } = await docker('exec', stack.containerName, 'sha256sum', f.path)
          assert.equal(stdout.split(/\s+/)[0], f.sha256)
        }
        if (!expectRemoval)
          assert.equal((await get(`/api/v1/downloads/${downloadId}`)).status, 'Moved')
      }
      const sources = (await readdir(local, { recursive: true }))
        .filter((f) => f.endsWith('.wav'))
        .sort()
      assert.equal(sources.length, expectRetainedSource ? 2 : 0)
      for (let i = 0; i < sources.length; i++)
        assert.equal(hash(await readFile(join(local, sources[i]))), expected[i].sha256)
      assert.equal((await inspect()).length, expectRemoval ? 0 : 1)
      const identity = []
      for (let i = 0; i < sources.length; i++) {
        const source = `/e2e/${type}/${sources[i].replaceAll('\\', '/')}`
        const { stdout } = await docker(
          'exec',
          stack.containerName,
          'stat',
          '-c',
          '%d:%i:%h',
          source,
          expected[i].path,
        )
        const [a, b] = stdout.trim().split(/\r?\n/)
        identity.push({
          source: a,
          destination: b,
          linked: a === b && Number(a.split(':')[2]) >= 2,
        })
      }
      for (const item of identity) {
        if (crossVolume) {
          assert.notEqual(item.source.split(':')[0], item.destination.split(':')[0])
          assert.equal(item.linked, false)
        } else if (action === 'hardlink/copy') assert.equal(item.linked, true)
      }
      const jobs = await get(`/api/v1/test/downloads/${downloadId}/jobs`)
      assert.equal(jobs.length, 1)
      assert.equal(jobs[0].status, 'Completed')
      assert.equal(jobs[0].filesImported, true)
      assert.equal(jobs[0].clientMarkedImported, true)
      if (hosted) {
        const history = await readHistory()
        assert.equal(
          history.filter((row) => row.eventType === 'Imported').length,
          1,
          'Exactly one committed import history event',
        )
        assert.equal(
          history.filter((row) => row.eventType === 'CleanupSucceeded').length,
          expectRemoval ? 1 : 0,
          'Expected cleanup history event count',
        )
        if (!expectRemoval)
          assert.equal(history.filter((row) => row.eventType === 'CleanupRequested').length, 0)
        if (expectRemoval) {
          const cleanup = history.find((row) => row.eventType === 'CleanupSucceeded')
          const details = typeof cleanup.data === 'string' ? JSON.parse(cleanup.data) : cleanup.data
          assert.equal(details.RemovalPolicy, cleanupPolicy)
          assert.equal(
            details.DeleteFiles,
            cleanupPolicy === 'remove_and_delete' && !expectRetainedSource,
          )
          assert.equal(details.ImportProof, 'CompletedProcessingJob')
          const response = await fetch(`${stack.apiUrl}/api/v1/downloads/${downloadId}`, {
            signal: AbortSignal.timeout(10000),
          })
          assert.equal(response.status, 404, 'Cleanup must retire the operational download record')
        }
      }
      const { stdout: physicalFiles } = await docker(
        'exec',
        stack.containerName,
        'find',
        destination,
        '-type',
        'f',
        '-name',
        '*.wav',
      )
      assert.deepEqual(
        physicalFiles.trim().split(/\r?\n/).sort(),
        expected.map((file) => file.path).sort(),
      )
      results.push({
        type,
        passed: true,
        action,
        crossVolume,
        crashPhase,
        downloadId,
        expected,
        sourceRetained: expectRetainedSource,
        hosted,
        cleanupPolicy,
        seedLimit,
        cleanupOutcome: expectRemoval
          ? 'removed'
          : cleanupBlocked
            ? 'ownership-unproven'
            : 'retained-by-policy',
        identity,
        ...(hosted ? { observations: 3, observationSeconds: 40 } : { repeatedCycles: 3 }),
        status: status.status,
      })
      console.log('PASS', JSON.stringify(results.at(-1)))
    } catch (e) {
      results.push({ type, passed: false, error: String(e) })
      console.error('FAIL', type, e.message)
    } finally {
      try {
        await docker('rm', '--force', '--volumes', clientName)
      } catch {}
    }
  }
} finally {
  try {
    const r = await docker('logs', newsName)
    console.log(r.stdout, r.stderr)
    await docker('rm', '--force', '--volumes', newsName)
  } catch {}
  console.log('MATRIX', JSON.stringify(results))
  await stack.dispose()
}
if (results.some((r) => !r.passed)) process.exitCode = 1
