import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './support/test.js'
import { audio, docker, torrent } from './support/download-client-fixtures.js'
import {
  liveClients,
  startLiveClient,
  verifySavedClientAuthentication,
  type LiveClientType,
  type NzbgetAuthenticationMode,
} from './support/live-download-clients.js'

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

for (const type of Object.keys(liveClients) as LiveClientType[]) {
  const scenarios: {
    mapped: boolean
    recoverGreeting: boolean
    name: string
    authentication?: NzbgetAuthenticationMode
  }[] = [
    { mapped: false, recoverGreeting: false, name: 'with direct paths' },
    { mapped: true, recoverGreeting: false, name: 'with remote path mapping' },
    ...(type === 'sabnzbd'
      ? [
          {
            mapped: false,
            recoverGreeting: true,
            name: 'after an NNTP greeting timeout and reconnect',
          },
        ]
      : []),
    ...(type === 'nzbget'
      ? [
          {
            mapped: false,
            recoverGreeting: false,
            name: 'with username-only authentication',
            authentication: 'username-only' as const,
          },
          {
            mapped: false,
            recoverGreeting: false,
            name: 'with authentication disabled',
            authentication: 'none' as const,
          },
        ]
      : []),
  ]
  for (const { mapped, recoverGreeting, name, authentication } of scenarios) {
    test(`${type} live client configures, downloads and imports ${name}`, async ({
      page,
      listenarr,
    }) => {
      test.setTimeout(240_000)
      const app = process.env.LISTENARR_E2E_CONTAINER
      const filesystem = process.env.LISTENARR_E2E_FILESYSTEM_DIR
      if (!app || !filesystem)
        throw new Error('Live download clients require the Docker E2E stack.')
      const definition = liveClients[type]
      const local = `/e2e/${type}-downloads`
      const remote = mapped ? '/downloads' : local
      const payload = audio()
      await mkdir(join(filesystem, `${type}-downloads`), { recursive: true })
      await writeFile(join(filesystem, 'deluge-source.wav'), payload)
      await writeFile(
        join(filesystem, 'deluge-fixture.torrent'),
        torrent(
          payload,
          'Live client E2E.wav',
          'http://127.0.0.1:4545/api/v1/test/downloads/media',
        ),
      )
      await writeFile(
        join(filesystem, 'client-fixture.nzb'),
        `<?xml version="1.0" encoding="UTF-8"?>
<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb"><file poster="fixture@invalid" date="1700000000" subject='"Live client E2E.wav" yEnc (1/1)'>
<groups><group>alt.binaries.test</group></groups><segments><segment bytes="${payload.length}" number="1">listenarr-e2e@fixture.invalid</segment></segments>
</file></nzb>`,
      )
      const client = await startLiveClient(type, app, filesystem, remote, {
        // Include the address probe and the first real connection, so at least one
        // downloader connection must time out and recover before completing the job.
        stallGreetingConnections: recoverGreeting ? 2 : 0,
        // Keep direct-path coverage on username/password and prove password-only RPC
        // through the mapped scenario's Test, Save, reopen, download and import.
        authentication:
          authentication ?? (type === 'nzbget' && mapped ? 'password-only' : 'username-password'),
      })
      let snapshot: unknown
      try {
        await page.goto('/settings#clients')
        await page.getByRole('button', { name: 'Add Download Client', exact: true }).click()
        const dialog = page.getByRole('dialog')
        await dialog.locator('#type').selectOption(type)
        await dialog.locator('#name').fill(`Live ${type}`)
        await dialog.locator('#host').fill('127.0.0.1')
        await dialog.locator('#port').fill(String(definition.port))
        await dialog.locator('#downloadPath').fill(remote)
        await dialog.locator('#category').fill('listenarr')
        await dialog.locator('#removeCompletedDownloads').selectOption('none')
        for (const [key, value] of Object.entries(client.credentials))
          await dialog.locator(`#${key}`).fill(value)
        // A password-only server accepts the old username too. Save it first, then
        // explicitly clear it below to exercise migration of an existing configuration.
        if (type === 'nzbget' && mapped) await dialog.locator('#username').fill('legacy-user')
        const testConnection = async () => {
          const response = page.waitForResponse(
            (r) =>
              r.url().endsWith('/api/v1/download-clients/test') && r.request().method() === 'POST',
          )
          await dialog.getByRole('button', { name: 'Test', exact: true }).click()
          expect(await (await response).json()).toMatchObject({ success: true })
        }
        await testConnection()
        const saved = page.waitForResponse(
          (r) => r.url().endsWith('/api/v1/download-clients') && r.request().method() === 'POST',
        )
        await dialog.getByRole('button', { name: 'Save', exact: true }).click()
        const { id: clientId } = (await (await saved).json()) as { id: string }
        expect(clientId).toBeTruthy()
        await expect(dialog).toBeHidden()
        const legacyBoolean = type === 'qbittorrent' && !mapped
        if (legacyBoolean) {
          const config = await listenarr.get<{ settings: Record<string, unknown> }>(
            `/api/v1/download-clients/${clientId}`,
          )
          // Existing API-created settings may use boolean strings accepted by the backend.
          await listenarr.send('POST', '/api/v1/download-clients', {
            ...config,
            settings: { ...config.settings, sequentialOrder: ' true ' },
          })
          const seeded = await listenarr.get<typeof config>(`/api/v1/download-clients/${clientId}`)
          expect(seeded.settings.sequentialOrder).toBe(' true ')
          // Reload the settings store after seeding through the API, as a fresh editor would.
          await page.reload()
        }
        await page
          .locator('.indexer-card')
          .filter({ has: page.getByRole('heading', { name: `Live ${type}`, exact: true }) })
          .getByTitle('Edit', { exact: true })
          .click()
        await expect(dialog.locator('#type')).toHaveValue(type)
        await expect(dialog.locator('#downloadPath')).toHaveValue(remote)
        await expect(dialog.locator('#category')).toHaveValue('listenarr')
        if (legacyBoolean)
          await expect(dialog.getByRole('checkbox', { name: /Sequential Order/ })).toBeChecked()
        if (authentication !== 'none') {
          await verifySavedClientAuthentication(
            page,
            `Live ${type}`,
            type === 'sabnzbd'
              ? 'apiKey'
              : authentication === 'username-only'
                ? 'username'
                : 'password',
          )
        }
        if (type === 'nzbget' && mapped) await dialog.locator('#username').fill('')
        // A fresh edit request must still authenticate with the saved/masked credentials.
        await testConnection()
        const resaved = page.waitForResponse(
          (r) => r.url().endsWith('/api/v1/download-clients') && r.request().method() === 'POST',
        )
        await dialog.getByRole('button', { name: 'Save', exact: true }).click()
        expect(await (await resaved).json()).toMatchObject({ id: clientId })
        await expect(dialog).toBeHidden()
        if (type === 'nzbget' && mapped) {
          const config = await listenarr.get<{ username: string }>(
            `/api/v1/download-clients/${clientId}`,
          )
          expect(config.username).toBe('')
        }
        if (legacyBoolean) {
          const config = await listenarr.get<{ settings: { sequentialOrder: boolean } }>(
            `/api/v1/download-clients/${clientId}`,
          )
          expect(config.settings.sequentialOrder).toBe(true)
        }
        if (mapped)
          await listenarr.send('POST', '/api/v1/remotepathmappings', {
            downloadClientId: clientId,
            remotePath: remote,
            localPath: local,
          })
        const profile = (await (
          await listenarr.send('POST', '/api/v1/qualityprofile', {
            name: 'Live WAV',
            preferredFormats: ['wav'],
            qualities: [],
            isDefault: false,
          })
        ).json()) as { id: number }
        const root = await listenarr.rootFolder('E2E Library')
        const { audiobook } = (await (
          await listenarr.send('POST', '/api/v1/library/add', {
            metadata: { title: 'Live client E2E', authors: ['E2E Author'], language: 'English' },
            qualityProfileId: profile.id,
            monitored: false,
            autoSearch: false,
            destinationPath: `${root.path}/Live client E2E`,
          })
        ).json()) as { audiobook: { id: number } }
        const { downloadReference } = (await (
          await listenarr.send(
            'POST',
            `/api/v1/test/downloads/${definition.torrent ? 'media-reference' : 'usenet-reference'}`,
          )
        ).json()) as { downloadReference: string }
        const { downloadId } = (await (
          await listenarr.send('POST', '/api/v1/download/send', {
            audiobookId: audiobook.id,
            downloadClientId: clientId,
            downloadReference,
          })
        ).json()) as { downloadId: string }
        expect(downloadId).toBeTruthy()
        await expect
          .poll(
            async () => {
              snapshot = await client.state()
              const items = snapshot as Record<string, unknown>[]
              if (items.length !== 1) return false
              const item = items[0]!
              if (type === 'qbittorrent')
                return (
                  item.progress === 1 &&
                  item.category === 'listenarr' &&
                  /^(uploading|stalledUP|forcedUP)$/.test(String(item.state))
                )
              if (type === 'transmission')
                return (
                  item.percentDone === 1 &&
                  item.status === 6 &&
                  (item.labels as string[]).includes('listenarr')
                )
              if (type === 'sabnzbd')
                return item.status === 'Completed' && item.category === 'listenarr'
              return (
                item.Status === 'SUCCESS/HEALTH' &&
                item.Category === 'listenarr' &&
                item.SuccessArticles === 1 &&
                item.FailedArticles === 0 &&
                item.MoveStatus === 'SUCCESS'
              )
            },
            { timeout: 90_000 },
          )
          .toBe(true)
        await expect
          .poll(
            async () => {
              await listenarr.send('POST', '/api/v1/test/downloads/process')
              return (await listenarr.get<{ status: string }>(`/api/v1/downloads/${downloadId}`))
                .status
            },
            { timeout: 45_000 },
          )
          .toBe('Moved')
        const book = await listenarr.get<{ files: { path: string; size: number }[] }>(
          `/api/v1/library/${audiobook.id}`,
        )
        expect(book.files).toHaveLength(1)
        expect(book.files[0]!.size).toBe(payload.length)
        const { stdout } = await docker('exec', app, 'sha256sum', book.files[0]!.path)
        expect(stdout.split(/\s/)[0]).toBe(hash(payload))
        if (recoverGreeting) {
          const { stdout: newsLog } = await docker('logs', client.news!)
          expect(newsLog.match(/Withholding greeting/g)).toHaveLength(2)
          expect(newsLog).toContain('BODY <listenarr-e2e@fixture.invalid>')
          const { stdout: clientLog, stderr } = await docker('logs', client.name)
          expect(clientLog + stderr).toContain('Timed out')
        }
        if (definition.torrent) {
          expect(
            hash(await readFile(join(filesystem, `${type}-downloads`, 'Live client E2E.wav'))),
          ).toBe(hash(payload))
          const state = (await client.state()) as Record<string, unknown>[]
          expect(state).toHaveLength(1)
          if (type === 'qbittorrent') {
            expect(state[0]).toMatchObject({ progress: 1, category: 'listenarr' })
            expect(state[0]?.state).toMatch(/^(uploading|stalledUP|forcedUP)$/)
          } else
            expect(state[0]).toMatchObject({ percentDone: 1, status: 6, labels: ['listenarr'] })
        }
        await page.goto(`/audiobooks/${audiobook.id}`)
        await expect(
          page.getByRole('heading', { name: 'Live client E2E', exact: true }),
        ).toBeVisible()
      } catch (error) {
        const diagnostics = await client.diagnostics().catch(() => snapshot ?? null)
        await test.info().attach(`${type}-status.json`, {
          body: JSON.stringify(diagnostics, null, 2),
          contentType: 'application/json',
        })
        for (const name of [client.name, client.news].filter((name): name is string =>
          Boolean(name),
        )) {
          const logs = await docker('logs', name)
          await test
            .info()
            .attach(`${name}.log`, { body: logs.stdout + logs.stderr, contentType: 'text/plain' })
        }
        throw error
      } finally {
        await client.stop()
      }
    })
  }
}
