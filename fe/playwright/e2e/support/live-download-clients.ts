import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect } from './test.js'
import { docker } from './download-client-fixtures.js'
import type { Page } from '@playwright/test'

export async function verifySavedClientAuthentication(
  page: Page,
  name: string,
  credential: string,
) {
  const dialog = page.getByRole('dialog')
  const testResult = async (button: ReturnType<Page['getByRole']>, success: boolean) => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/api/v1/download-clients/test') && r.request().method() === 'POST',
    )
    await button.click()
    expect(await (await response).json()).toMatchObject({ success })
  }
  await dialog.locator(`#${credential}`).fill('incorrect-unsaved-credential')
  await testResult(dialog.getByRole('button', { name: 'Test', exact: true }), false)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  const card = page
    .locator('.indexer-card')
    .filter({ has: page.getByRole('heading', { name, exact: true }) })
  await testResult(card.getByTitle('Test', { exact: true }), true)
  await card.getByTitle('Edit', { exact: true }).click()
  await expect(dialog.locator(`#${credential}`)).not.toHaveValue('incorrect-unsaved-credential')
  await testResult(dialog.getByRole('button', { name: 'Test', exact: true }), true)
}

export type NzbgetAuthenticationMode =
  | 'username-password'
  | 'password-only'
  | 'username-only'
  | 'none'

export const liveClients = {
  qbittorrent: {
    port: 8080,
    image:
      'lscr.io/linuxserver/qbittorrent@sha256:e887804fa9de4c60f5f0fb1f3a7e4febe40a8f69fe736f70c4e8589b1f868dab',
    torrent: true,
  },
  transmission: {
    port: 9091,
    image:
      'lscr.io/linuxserver/transmission@sha256:dcb8d17da64dbcdcb3662a3dbaa491d864d0f3eb6f8c0701244a25a61abf0da9',
    torrent: true,
  },
  sabnzbd: {
    port: 8085,
    image:
      'lscr.io/linuxserver/sabnzbd@sha256:3ac1c9ea03bafa2588dd8acdcb809857bae305e71d2d90e11d689c78076a9c01',
    torrent: false,
  },
  nzbget: {
    port: 6789,
    image:
      'lscr.io/linuxserver/nzbget@sha256:c2c2d92d62e6c1c2ed054fc0bbfc9ca3629b38ba7d10714af0031a46ea92e18d',
    torrent: false,
  },
} as const
export type LiveClientType = keyof typeof liveClients

async function ensureImage(image: string) {
  try {
    await docker('image', 'inspect', image)
  } catch {
    await docker('pull', image)
  }
}

export async function startLiveClient(
  type: LiveClientType,
  app: string,
  filesystem: string,
  remote: string,
  options: { stallGreetingConnections?: number; authentication?: NzbgetAuthenticationMode } = {},
) {
  const definition = liveClients[type]
  const name = `${app}-${type}-live`
  const news = `${name}-news`
  const config = join(filesystem, `${type}-config`)
  const downloads = join(filesystem, `${type}-downloads`)
  const password = randomBytes(16).toString('hex')
  const authentication = options.authentication ?? 'username-password'
  const nzbgetUsername =
    authentication === 'password-only' || authentication === 'none' ? '' : 'fixture'
  const nzbgetPassword =
    authentication === 'username-only' || authentication === 'none' ? '' : password
  const apiKey = randomBytes(16).toString('hex')
  await mkdir(config, { recursive: true })
  await mkdir(downloads, { recursive: true })
  await ensureImage(definition.image)
  if (type === 'transmission')
    await writeFile(
      join(config, 'settings.json'),
      JSON.stringify({
        'rpc-bind-address': '0.0.0.0',
        'rpc-whitelist-enabled': false,
        'rpc-host-whitelist-enabled': false,
        'dht-enabled': false,
        'pex-enabled': false,
        'lpd-enabled': false,
        'port-forwarding-enabled': false,
        'download-dir': remote,
      }),
    )
  if (type === 'sabnzbd')
    await writeFile(
      join(config, 'sabnzbd.ini'),
      `[misc]
host = 0.0.0.0
port = 8085
api_key = ${apiKey}
nzb_key = ${randomBytes(16).toString('hex')}
download_dir = ${remote}/incomplete
complete_dir = ${remote}/complete
check_new_rel = 0
folder_rename = 0
direct_unpack = 0
unwanted_extensions = ,
[categories]
[[listenarr]]
name = listenarr
dir =
pp = 0
script = None
priority = 0
`,
    )
  if (type === 'nzbget') {
    const { stdout } = await docker(
      'run',
      '--rm',
      '--entrypoint',
      'cat',
      definition.image,
      '/app/nzbget/share/nzbget/nzbget.conf',
    )
    let content = stdout
    const configOptions: Record<string, string> = {
      MainDir: remote,
      DestDir: `${remote}/complete`,
      InterDir: `${remote}/incomplete`,
      ControlIP: '0.0.0.0',
      // NZBGet's shipped loopback exemption would otherwise bypass every
      // credential check because this fixture shares the app's network.
      AuthorizedIP: '',
      ControlUsername: authentication === 'username-only' ? 'administrator' : nzbgetUsername,
      ControlPassword: authentication === 'none' ? '' : password,
      RestrictedUsername: authentication === 'username-only' ? nzbgetUsername : '',
      RestrictedPassword: '',
      'Server1.Active': 'yes',
      'Server1.Host': '127.0.0.1',
      'Server1.Port': '1119',
      'Server1.Username': '',
      'Server1.Password': '',
      'Server1.Encryption': 'no',
      'Server1.Connections': '1',
      'Server1.Level': '0',
      'Server1.Optional': 'no',
      'Category1.Name': 'listenarr',
      'Category1.DestDir': `${remote}/complete/listenarr`,
      Unpack: 'no',
      KeepHistory: '7',
      ArticleCache: '0',
      UpdateCheck: 'none',
    }
    for (const [key, value] of Object.entries(configOptions)) {
      const pattern = new RegExp(`^${key.replaceAll('.', '\\.')}=.*$`, 'm')
      content = pattern.test(content)
        ? content.replace(pattern, `${key}=${value}`)
        : `${content}\n${key}=${value}`
    }
    await writeFile(join(config, 'nzbget.conf'), content)
  }
  let started = false
  let newsStarted = false
  const stop = async () => {
    try {
      if (started) await docker('rm', '--force', '--volumes', name)
    } finally {
      if (newsStarted) await docker('rm', '--force', '--volumes', news)
    }
  }
  try {
    if (!definition.torrent) {
      const python =
        'python@sha256:191083cdf6c7bda8c76158983163ead5d5cf7b77cf3033e805bb0f5296f51b4b'
      await ensureImage(python)
      await docker(
        'run',
        '--detach',
        '--name',
        news,
        '--network',
        `container:${app}`,
        '--env',
        `STALL_GREETING_CONNECTIONS=${options.stallGreetingConnections ?? 0}`,
        '--volume',
        `${filesystem}:/fixture:ro`,
        '--volume',
        `${resolve('playwright/e2e/support/nntp-fixture.py')}:/nntp-fixture.py:ro`,
        python,
        'python',
        '-u',
        '/nntp-fixture.py',
      )
      newsStarted = true
      await expect
        .poll(async () => (await docker('logs', news)).stdout)
        .toContain('NNTP fixture ready')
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
      ...(type === 'transmission' ? ['--env', 'USER=fixture', '--env', `PASS=${password}`] : []),
      ...(type === 'sabnzbd'
        ? [
            '--env',
            'PYTHONPATH=/e2e-python',
            '--volume',
            `${resolve('playwright/e2e/support/sabnzbd-sitecustomize.py')}:/e2e-python/sitecustomize.py:ro`,
          ]
        : []),
      '--volume',
      `${config}:/config`,
      '--volume',
      `${downloads}:${remote}`,
      definition.image,
    )
    started = true
    const curl = async (path: string, args: string[] = []) =>
      (
        await docker(
          'exec',
          name,
          'curl',
          '--silent',
          '--show-error',
          '--max-time',
          '5',
          ...args,
          `http://127.0.0.1:${definition.port}${path}`,
        )
      ).stdout
    const credentials: Record<string, string> = {}
    let state: () => Promise<unknown>
    let diagnostics: (() => Promise<unknown>) | undefined
    if (type === 'qbittorrent') {
      let temporary = ''
      await expect
        .poll(
          async () => {
            const logs = await docker('logs', name)
            temporary =
              /temporary password is provided for this session:\s*(\S+)/i.exec(
                logs.stdout + logs.stderr,
              )?.[1] ?? ''
            return temporary.length > 0
          },
          { timeout: 45_000 },
        )
        .toBe(true)
      credentials.username = 'admin'
      credentials.password = temporary
      const request = (method: string, form?: Record<string, string>) =>
        curl(`/api/v2/${method}`, [
          '--fail',
          '--cookie',
          '/tmp/e2e-cookies',
          '--cookie-jar',
          '/tmp/e2e-cookies',
          '--referer',
          'http://127.0.0.1:8080/',
          ...(form ? ['--data', new URLSearchParams(form).toString()] : []),
        ])
      await request('auth/login', credentials)
      // Recent qBittorrent versions return an empty successful login response.
      // Prove authentication with the protected API rather than a version-specific body.
      expect(await request('app/version')).toMatch(/^v?\d+\./)
      await request('app/setPreferences', {
        json: JSON.stringify({ dht: false, pex: false, lsd: false, upnp: false }),
      })
      state = async () => JSON.parse(await request('torrents/info'))
    } else if (type === 'transmission') {
      credentials.username = 'fixture'
      credentials.password = password
      let session = ''
      const rpc = async (method: string, args: object = {}): Promise<Record<string, unknown>> => {
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await curl('/transmission/rpc', [
            '--include',
            '--user',
            `fixture:${password}`,
            '--header',
            `X-Transmission-Session-Id: ${session}`,
            '--header',
            'Content-Type: application/json',
            '--data',
            JSON.stringify({ method, arguments: args }),
          ])
          if (/^HTTP\/\S+ 409/m.test(result)) {
            session = /X-Transmission-Session-Id:\s*([^\r\n]+)/i.exec(result)?.[1] ?? ''
            continue
          }
          const response = JSON.parse(result.split('\r\n\r\n').at(-1)!)
          if (response.result !== 'success')
            throw new Error(`Transmission ${method}: ${response.result}`)
          return response.arguments
        }
        throw new Error('Transmission session negotiation failed')
      }
      await expect
        .poll(
          async () => {
            try {
              await rpc('session-get')
              return true
            } catch {
              return false
            }
          },
          { timeout: 45_000 },
        )
        .toBe(true)
      state = async () =>
        (
          await rpc('torrent-get', {
            fields: ['hashString', 'percentDone', 'status', 'labels', 'downloadDir'],
          })
        ).torrents
    } else if (type === 'sabnzbd') {
      credentials.apiKey = apiKey
      const request = async (mode: string, parameters: Record<string, string> = {}) =>
        JSON.parse(
          await curl(
            `/api?${new URLSearchParams({ apikey: apiKey, output: 'json', mode, ...parameters })}`,
            ['--fail'],
          ),
        )
      await expect
        .poll(
          async () => {
            try {
              return Boolean((await request('version')).version)
            } catch {
              return false
            }
          },
          { timeout: 45_000 },
        )
        .toBe(true)
      // Add a new server after startup migrations. Pre-writing it into a minimal INI
      // makes SABnzbd treat it as legacy and force pipelining_requests from 2 to 1.
      await request('set_config', {
        section: 'servers',
        keyword: 'fixture',
        host: '127.0.0.1',
        port: '1119',
        connections: '1',
        timeout: '20',
        enable: '1',
        ssl: '0',
      })
      expect(await request('get_config', { section: 'servers', keyword: 'fixture' })).toMatchObject(
        {
          config: {
            servers: [{ host: '127.0.0.1', port: 1119, timeout: 20, pipelining_requests: 2 }],
          },
        },
      )
      const startupLog = await docker('logs', name)
      expect(startupLog.stdout + startupLog.stderr).toContain('SAB E2E thread diagnostics enabled')
      state = async () => (await request('history')).history.slots
      diagnostics = async () => {
        const names = ['history', 'queue', 'servers', 'directWrite', 'fullStatus']
        const results = await Promise.allSettled([
          request('history'),
          request('queue'),
          request('get_config', { section: 'servers' }),
          request('get_config', { section: 'misc', keyword: 'direct_write' }),
          request('fullstatus'),
        ])
        return Object.fromEntries(
          results.map((result, index) => [
            names[index],
            result.status === 'fulfilled' ? result.value : { error: String(result.reason) },
          ]),
        )
      }
    } else {
      credentials.username = nzbgetUsername
      credentials.password = nzbgetPassword
      const rpc = async (method: string, params: unknown[] = []) => {
        const result = JSON.parse(
          await curl('/jsonrpc', [
            '--fail',
            '--user',
            `${credentials.username}:${credentials.password}`,
            '--header',
            'Content-Type: application/json',
            '--data',
            JSON.stringify({ method, params, id: 1 }),
          ]),
        )
        if (result.error) throw new Error(JSON.stringify(result.error))
        return result.result
      }
      await expect
        .poll(
          async () => {
            try {
              return Boolean(await rpc('version'))
            } catch {
              return false
            }
          },
          { timeout: 45_000 },
        )
        .toBe(true)
      state = () => rpc('history', [false])
    }
    return {
      name,
      credentials,
      state,
      diagnostics: diagnostics ?? state,
      stop,
      news: newsStarted ? news : undefined,
    }
  } catch (error) {
    try {
      if (started) {
        const logs = await docker('logs', name)
        console.error(logs.stdout, logs.stderr)
      }
      if (newsStarted) {
        const logs = await docker('logs', news)
        console.error(logs.stdout, logs.stderr)
      }
    } finally {
      await stop()
    }
    throw error
  }
}
