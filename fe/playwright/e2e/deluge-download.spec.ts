import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './support/test.js'
import { audio, docker, torrent } from './support/download-client-fixtures.js'
import { verifySavedClientAuthentication } from './support/live-download-clients.js'
import { restartApp } from '../support/docker-stack.js'

const image =
  'lscr.io/linuxserver/deluge@sha256:52314116ba684ae5cdcbd380758be2a5f7cc866b4235f44ba7af8ff7c35c42b7'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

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
    await writeFile(
      join(filesystem, 'deluge-fixture.torrent'),
      torrent(payload, 'Deluge E2E.wav', 'http://127.0.0.1:4545/api/v1/test/downloads/media'),
    )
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
        username: 'legacy-unused-username',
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
      if (mapped) {
        await restartApp()
      }
      await page.goto('/settings#clients')
      await page
        .locator('.indexer-card')
        .filter({ hasText: client.name })
        .getByTitle('Edit', { exact: true })
        .click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.locator('#username')).toHaveCount(0)
      await expect(dialog.locator('#password')).toBeVisible()
      await verifySavedClientAuthentication(page, client.name, 'password')
      const saved = page.waitForResponse(
        (r) => r.url().endsWith('/api/v1/download-clients') && r.request().method() === 'POST',
      )
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      expect(await (await saved).json()).toMatchObject({ id: clientId })
      await expect(dialog).toBeHidden()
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
      const bookResponse = await listenarr.send('POST', '/api/v1/library/add', {
        metadata: { title: 'Deluge E2E', authors: ['E2E Author'], language: 'English' },
        qualityProfileId: profile.id,
        monitored: false,
        autoSearch: false,
        destinationPath: `${root.path}/Deluge E2E`,
      })
      const { audiobook } = (await bookResponse.json()) as { audiobook: { id: number } }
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
          const book = await listenarr.get<{ files: unknown[] }>(`/api/v1/library/${audiobook.id}`)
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
      const book = await listenarr.get<{ files: { path: string; size: number }[] }>(
        `/api/v1/library/${audiobook.id}`,
      )
      expect(book.files).toHaveLength(1)
      expect(book.files[0]!.size).toBe(payload.length)
      const { stdout } = await docker('exec', app, 'sha256sum', book.files[0]!.path)
      expect(stdout.split(/\s/)[0]).toBe(hash(payload))
      expect(hash(await readFile(join(filesystem, 'deluge-downloads', 'Deluge E2E.wav')))).toBe(
        hash(payload),
      )
      expect(await rpc<string[]>('label.get_labels')).toContain('listenarr')
      if (mapped) expect(await rpc<string[]>('label.get_labels')).toContain('listenarr-imported')
      // Deluge's Web UI caches torrent status for 1.5 seconds after a label change.
      await expect
        .poll(
          async () => {
            const snapshot = await rpc<{
              torrents: Record<string, { label: string; state: string }>
            }>('web.update_ui', [['label', 'state'], {}])
            lastSnapshot = snapshot
            return Object.values(snapshot.torrents).map(({ label, state }) => ({ label, state }))
          },
          { timeout: 10_000 },
        )
        .toEqual([{ label: mapped ? 'listenarr-imported' : 'listenarr', state: 'Seeding' }])
      await page.goto(`/audiobooks/${audiobook.id}`)
      await expect(page.getByRole('heading', { name: 'Deluge E2E', exact: true })).toBeVisible()
    } catch (error) {
      await test.info().attach('deluge-status.json', {
        body: JSON.stringify(lastSnapshot ?? null, null, 2),
        contentType: 'application/json',
      })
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
