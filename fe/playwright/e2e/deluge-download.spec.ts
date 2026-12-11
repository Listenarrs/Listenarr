import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from './support/test.js'

const exec = promisify(execFile)
const image =
  'lscr.io/linuxserver/deluge@sha256:52314116ba684ae5cdcbd380758be2a5f7cc866b4235f44ba7af8ff7c35c42b7'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function docker(...args: string[]) {
  return exec('docker', args, { timeout: 120_000 })
}

// A private, trackerless torrent whose only source is the isolated test host.
function torrent(payload: Buffer) {
  const pieces: Buffer[] = []
  for (let offset = 0; offset < payload.length; offset += 16384)
    pieces.push(
      createHash('sha1')
        .update(payload.subarray(offset, offset + 16384))
        .digest(),
    )
  const text = (value: string | Buffer) => {
    const bytes = Buffer.from(value)
    return Buffer.concat([Buffer.from(`${bytes.length}:`), bytes])
  }
  return Buffer.concat([
    Buffer.from(`d4:infod6:lengthi${payload.length}e4:name`),
    text('Deluge E2E.wav'),
    Buffer.from('12:piece lengthi16384e6:pieces'),
    text(Buffer.concat(pieces)),
    Buffer.from('7:privatei1ee8:url-list'),
    text('http://127.0.0.1:4545/api/v1/test/downloads/media'),
    Buffer.from('e'),
  ])
}

function audio() {
  const bytes = Buffer.alloc(262144)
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
  return bytes
}

for (const mapped of [false, true]) {
  test(`Deluge imports a real torrent and retains its source${mapped ? ' after paused submission with remote path mapping and a post-import label' : ''}`, async ({
    listenarr,
    page,
  }) => {
    test.setTimeout(180_000)
    const app = process.env.LISTENARR_E2E_CONTAINER
    const filesystem = process.env.LISTENARR_E2E_FILESYSTEM_DIR
    if (!app || !filesystem) throw new Error('The Deluge scenario needs the Docker E2E stack.')
    const name = `${app}-deluge`
    const localDownloads = '/e2e/deluge-downloads'
    const remoteDownloads = mapped ? '/downloads' : localDownloads
    const clientId = 'e2e-deluge'
    const payload = audio()
    await mkdir(join(filesystem, 'deluge-downloads'), { recursive: true })
    await writeFile(join(filesystem, 'deluge-source.wav'), payload)
    await writeFile(join(filesystem, 'deluge-fixture.torrent'), torrent(payload))
    try {
      await docker('image', 'inspect', image)
    } catch {
      await docker('pull', image)
    }
    await docker(
      'run',
      '--detach',
      '--name',
      name,
      '--network',
      `container:${app}`,
      '--env',
      `PUID=${process.getuid?.() ?? 0}`,
      '--env',
      `PGID=${process.getgid?.() ?? 0}`,
      '--volume',
      `${join(filesystem, 'deluge-downloads')}:${remoteDownloads}`,
      image,
    )
    let lastSnapshot: unknown
    let lastDaemonStatus: unknown
    try {
      const rpc = async <T>(method: string, params: unknown[] = []): Promise<T> => {
        const { stdout } = await docker(
          'exec',
          name,
          'curl',
          '--fail',
          '--silent',
          '--show-error',
          '--max-time',
          '5',
          '--cookie',
          '/tmp/e2e-cookies',
          '--cookie-jar',
          '/tmp/e2e-cookies',
          '--header',
          'Content-Type: application/json',
          '--data',
          JSON.stringify({ method, params, id: 1 }),
          'http://127.0.0.1:8112/json',
        )
        const response = JSON.parse(stdout) as { result: T; error: unknown }
        if (response.error) throw new Error(`${method}: ${JSON.stringify(response.error)}`)
        return response.result
      }
      await expect
        .poll(
          async () => {
            try {
              return await rpc<boolean>('auth.login', ['deluge'])
            } catch {
              return false
            }
          },
          { timeout: 45_000 },
        )
        .toBe(true)
      const hosts = await rpc<[string, string, number, string][]>('web.get_hosts')
      if (!hosts[0]) throw new Error('Deluge has no configured local daemon.')
      await expect
        .poll(
          async () => {
            try {
              await rpc('web.connect', [hosts[0]![0]])
              return await rpc<boolean>('web.connected')
            } catch {
              return false
            }
          },
          { timeout: 45_000 },
        )
        .toBe(true)
      await rpc('core.set_config', [
        { dht: false, lsd: false, upnp: false, natpmp: false, utpex: false },
      ])
      await rpc('core.enable_plugin', ['Label'])
      expect(await rpc<string[]>('label.get_labels')).not.toContain('listenarr')
      const client = {
        id: clientId,
        name: 'E2E Deluge',
        type: 'deluge',
        host: '127.0.0.1',
        port: 8112,
        password: 'deluge',
        isEnabled: true,
        downloadPath: remoteDownloads,
        removeCompletedDownloads: 'none',
        settings: {
          category: 'listenarr',
          ...(mapped ? { addPaused: true, postImportCategory: 'listenarr-imported' } : {}),
        },
      }
      const connection = await listenarr.send('POST', '/api/v1/download-clients/test', client)
      expect(await connection.json()).toMatchObject({ success: true })
      await listenarr.send('POST', '/api/v1/download-clients', client)
      if (mapped)
        await listenarr.send('POST', '/api/v1/remotepathmappings', {
          downloadClientId: clientId,
          remotePath: remoteDownloads,
          localPath: localDownloads,
        })
      const profileResponse = await listenarr.send('POST', '/api/v1/qualityprofile', {
        name: 'E2E WAV',
        preferredFormats: ['wav'],
        qualities: [],
        isDefault: false,
      })
      const profile = (await profileResponse.json()) as { id: number }
      const root = await listenarr.rootFolder('E2E Library')
      const title = 'Deluge E2E'
      const subtitle = 'Separate Subtitle'
      const destination = mapped
        ? `${root.path}/Favorites/Custom Destination`
        : `${root.path}/E2E Author/${title}`
      const relativeFile = mapped ? `Chapters/${title} - ${subtitle}.wav` : `${title}.wav`
      const settingsPath = '/api/v1/configuration/settings'
      const settings = await listenarr.get<Record<string, unknown>>(settingsPath)
      await listenarr.send('POST', settingsPath, {
        ...settings,
        outputPath: root.path,
        folderNamingPattern: '{Author}/{Title}',
        fileNamingPattern: mapped ? 'Chapters/{Title} - {Subtitle}' : '{Title}',
      })
      const bookResponse = await listenarr.send('POST', '/api/v1/library/add', {
        metadata: { title, subtitle, authors: ['E2E Author'], language: 'English' },
        qualityProfileId: profile.id,
        monitored: false,
        autoSearch: false,
        destinationPath: destination,
        destinationRoot: root.path,
      })
      const { audiobook } = (await bookResponse.json()) as { audiobook: { id: number } }
      expect((await listenarr.book(audiobook.id)).basePath).toBe(destination)
      const referenceResponse = await listenarr.send(
        'POST',
        '/api/v1/test/downloads/media-reference',
      )
      const { downloadReference } = (await referenceResponse.json()) as {
        downloadReference: string
      }
      const sent = await listenarr.send('POST', '/api/v1/download/send', {
        audiobookId: audiobook.id,
        downloadClientId: clientId,
        downloadReference,
      })
      const { downloadId } = (await sent.json()) as { downloadId: string }
      if (mapped) {
        const pausedSnapshot = () =>
          rpc<{
            torrents: Record<string, { state: string; label: string; total_done: number }>
          }>('web.update_ui', [['state', 'label', 'total_done'], {}])
        await expect
          .poll(async () => {
            const snapshot = await pausedSnapshot()
            lastSnapshot = snapshot
            return Object.values(snapshot.torrents)
          })
          .toEqual([{ state: 'Paused', label: 'listenarr', total_done: 0 }])

        // Exercise the real monitor/import processors while paused: no imported file or
        // post-import label may appear before the torrent has actually downloaded.
        for (let cycle = 0; cycle < 2; cycle++) {
          await listenarr.send('POST', '/api/v1/test/downloads/process')
          const download = await listenarr.get<{ status: string }>(
            `/api/v1/downloads/${downloadId}`,
          )
          expect(download.status).not.toBe('Moved')
          const book = await listenarr.get<{ basePath: string; files: unknown[] }>(
            `/api/v1/library/${audiobook.id}`,
          )
          expect(book.basePath).toBe(destination)
          expect(book.files).toHaveLength(0)
          expect(Object.values((await pausedSnapshot()).torrents)).toEqual([
            { state: 'Paused', label: 'listenarr', total_done: 0 },
          ])
          expect(await rpc<string[]>('label.get_labels')).not.toContain('listenarr-imported')
        }
        const ids = Object.keys((await pausedSnapshot()).torrents)
        expect(ids).toHaveLength(1)
        await rpc('core.resume_torrent', [ids])
      }
      await expect
        .poll(
          async () => {
            const snapshot = await rpc<{ torrents: Record<string, { state: string }> }>(
              'web.update_ui',
              [['state', 'message', 'progress', 'save_path'], {}],
            )
            lastSnapshot = snapshot
            return Object.values(snapshot.torrents).map(({ state }) => state)
          },
          { timeout: 60_000 },
        )
        .toEqual(['Seeding'])
      await expect
        .poll(
          async () => {
            await listenarr.send('POST', '/api/v1/test/downloads/process')
            return (await listenarr.get<{ status: string }>(`/api/v1/downloads/${downloadId}`))
              .status
          },
          { timeout: 30_000 },
        )
        .toBe('Moved')
      // Repeated monitor/import cycles must not create another file or change the
      // logical book directory, even when the file pattern includes subfolders.
      for (let cycle = 0; cycle < 3; cycle++) {
        if (cycle > 0) await listenarr.send('POST', '/api/v1/test/downloads/process')
        const book = await listenarr.get<{
          basePath: string
          files: { path: string; size: number }[]
        }>(`/api/v1/library/${audiobook.id}`)
        expect(book.basePath).toBe(destination)
        expect(book.files).toHaveLength(1)
        expect(book.files[0]).toMatchObject({
          path: `${destination}/${relativeFile}`,
          size: payload.length,
        })
        const { stdout } = await docker('exec', app, 'sha256sum', book.files[0]!.path)
        expect(stdout.split(/\s/)[0]).toBe(hash(payload))
        expect(
          (await listenarr.get<{ status: string }>(`/api/v1/downloads/${downloadId}`)).status,
        ).toBe('Moved')
      }
      expect(hash(await readFile(join(filesystem, 'deluge-downloads', 'Deluge E2E.wav')))).toBe(
        hash(payload),
      )
      expect(await rpc<string[]>('label.get_labels')).toContain('listenarr')
      if (mapped) expect(await rpc<string[]>('label.get_labels')).toContain('listenarr-imported')
      // web.update_ui caches torrent status for 1.5s and can return the pre-import label.
      // Read the retained torrent directly from the daemon after Listenarr reports Moved.
      const torrentIds = await rpc<string[]>('core.get_session_state')
      if (torrentIds.length !== 1)
        throw new Error(
          torrentIds.length === 0
            ? 'Deluge no longer retains the imported torrent: core.get_session_state returned no torrents after Listenarr reported Moved.'
            : `Deluge should retain exactly one torrent after import, but core.get_session_state returned ${torrentIds.length}: ${JSON.stringify(torrentIds)}`,
        )
      const torrentId = torrentIds[0]!
      const status = await rpc<Partial<{ label: string; state: string }>>(
        'core.get_torrent_status',
        [torrentId, ['label', 'state']],
      )
      if (Object.keys(status).length === 0)
        throw new Error(
          `Deluge no longer reports the retained torrent ${torrentId}: core.get_torrent_status returned an empty status after Listenarr reported Moved.`,
        )
      lastDaemonStatus = { torrents: { [torrentId]: status } }
      expect(status).toMatchObject({
        label: mapped ? 'listenarr-imported' : 'listenarr',
        state: 'Seeding',
      })
      await page.goto(`/audiobooks/${audiobook.id}`)
      await expect(page.getByRole('heading', { name: 'Deluge E2E', exact: true })).toBeVisible()
    } catch (error) {
      await test.info().attach('deluge-status.json', {
        body: JSON.stringify(lastSnapshot ?? null, null, 2),
        contentType: 'application/json',
      })
      if (lastDaemonStatus !== undefined) {
        await test.info().attach('deluge-daemon-status.json', {
          body: JSON.stringify(lastDaemonStatus, null, 2),
          contentType: 'application/json',
        })
      }
      const logs = await docker('logs', name)
      await test
        .info()
        .attach('deluge.log', { body: logs.stdout + logs.stderr, contentType: 'text/plain' })
      throw error
    } finally {
      await docker('rm', '--force', '--volumes', name)
    }
  })
}
