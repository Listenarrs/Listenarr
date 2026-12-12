import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Configure and inspect a real, disposable client. Application submission and
// import remain in the scenario, so client-specific RPC details stay here.
export async function startClient({
  stack,
  type,
  image,
  local,
  remote,
  clientName,
  title,
  docker,
  until,
}) {
  const usenet = ['sabnzbd', 'nzbget'].includes(type)
  const sab = type === 'sabnzbd'
  let username = '',
    password = '',
    apiKey = ''
  let inspect, releaseSource, setSeedRatioLimit
  const port =
    type === 'qbittorrent'
      ? 8080
      : type === 'transmission'
        ? 9091
        : type === 'deluge'
          ? 8112
          : sab
            ? 8081
            : 6789
  const extra = []
  if (usenet) {
    await mkdir(join(local, 'complete'), { recursive: true })
    await mkdir(join(local, 'completed'), { recursive: true })
    await mkdir(join(local, 'incomplete'), { recursive: true })
    await mkdir(join(local, 'intermediate'), { recursive: true })
    const config = join(stack.filesystemDirectory, `${type}-config`)
    await mkdir(config, { recursive: true })
    const file = sab ? 'sabnzbd.ini' : 'nzbget.conf'
    const probe = `${clientName}-config`
    try {
      await docker(
        'run',
        '--detach',
        '--pull=never',
        '--name',
        probe,
        '--network',
        'none',
        '--env',
        `PUID=${process.getuid?.() ?? 0}`,
        '--env',
        `PGID=${process.getgid?.() ?? 0}`,
        image,
      )
      await until(async () => {
        await docker('exec', probe, 'test', '-s', `/config/${file}`)
        return true
      }, `${type} fixture config ready`)
      await docker('stop', probe)
      await docker('cp', `${probe}:/config/${file}`, join(config, file))
    } finally {
      await docker('rm', '--force', '--volumes', probe).catch(() => {})
    }
    let ini = await readFile(join(config, file), 'utf8')
    const set = (key, val) => {
      const re = new RegExp(`^${key.replaceAll('.', '\\.')}\\s*=.*$`, 'm')
      assert.match(ini, re)
      ini = ini.replace(re, `${key}=${val}`)
    }
    if (sab) {
      apiKey = /^api_key\s*=\s*(\S+)/m.exec(ini)[1]
      set('host', '0.0.0.0')
      set('port', '8081')
      set('download_dir', '/downloads/incomplete')
      set('complete_dir', '/downloads/complete')
      set('host_whitelist', 'localhost, 127.0.0.1,')
      set('check_new_rel', '0')
      ini +=
        '\n[servers]\n[[fixture]]\nname=fixture\nhost=127.0.0.1\nport=11900\nusername=""\npassword=""\nconnections=1\nssl=0\nenable=1\noptional=0\nretention=0\npriority=0\n[categories]\n[[listenarr]]\nname=listenarr\norder=1\npp=0\nscript=None\ndir=listenarr\nnewzbin=""\npriority=0\n'
    } else {
      username = 'matrix'
      password = randomUUID()
      for (const [key, val] of Object.entries({
        'Server1.Host': '127.0.0.1',
        'Server1.Port': '11900',
        'Server1.Encryption': 'no',
        'Server1.Username': '',
        'Server1.Password': '',
        'Server1.Connections': '1',
        'Category1.Name': 'listenarr',
        ControlUsername: username,
        ControlPassword: password,
        ParCheck: 'manual',
        Unpack: 'no',
      }))
        set(key, val)
    }
    await writeFile(join(config, file), ini)
    extra.push('--volume', `${config}:/config`)
  }
  await docker(
    'run',
    '--detach',
    '--pull=never',
    '--name',
    clientName,
    '--network',
    `container:${stack.containerName}`,
    '--env',
    `PUID=${process.getuid?.() ?? 0}`,
    '--env',
    `PGID=${process.getgid?.() ?? 0}`,
    ...(type === 'qbittorrent' ? ['--env', 'WEBUI_PORT=8080'] : []),
    '--volume',
    `${local}:${remote}`,
    ...extra,
    image,
  )
  if (type === 'qbittorrent') {
    username = 'admin'
    password = await until(async () => {
      const { stdout, stderr } = await docker('logs', clientName)
      return /temporary password is provided for this session:\s*(\S+)/i.exec(stdout + stderr)?.[1]
    }, 'qBittorrent password')
    const q = async (path, form) => {
      const { stdout } = await docker(
        'exec',
        clientName,
        'curl',
        '--fail',
        '--silent',
        '--show-error',
        '--max-time',
        '5',
        '--cookie',
        '/tmp/matrix.cookies',
        '--cookie-jar',
        '/tmp/matrix.cookies',
        '--referer',
        'http://127.0.0.1:8080/',
        ...(form ? ['--data', new URLSearchParams(form).toString()] : []),
        `http://127.0.0.1:8080/api/v2/${path}`,
      )
      return stdout
    }
    await until(async () => {
      await q('auth/login', { username, password })
      return Array.isArray(JSON.parse(await q('torrents/info')))
    }, 'qBittorrent login')
    await q('app/setPreferences', {
      json: JSON.stringify({
        dht: false,
        pex: false,
        lsd: false,
        upnp: false,
        max_ratio_enabled: false,
        max_seeding_time_enabled: false,
      }),
    })
    inspect = async () => JSON.parse(await q('torrents/info'))
    setSeedRatioLimit = async (limit) => {
      const rows = await inspect()
      assert.equal(rows.length, 1)
      assert.equal(rows[0].ratio_limit, -2, 'Fixture torrent must inherit the global limit')
      await q('app/setPreferences', {
        json: JSON.stringify({ max_ratio_enabled: limit !== null, max_ratio: limit ?? 2 }),
      })
      await until(async () => {
        const current = (await inspect())[0]
        const prefs = JSON.parse(await q('app/preferences'))
        if (!current || current.ratio_limit !== -2 || prefs.max_ratio_enabled !== (limit !== null))
          return false
        if (limit !== null) assert.equal(prefs.max_ratio, limit)
        if (limit !== null)
          assert.ok(current.ratio < limit, 'Fixture ratio must remain below its limit')
        return true
      }, 'qBittorrent effective ratio limit')
    }
    releaseSource = async () => {
      const rows = await inspect()
      assert.equal(rows.length, 1)
      assert.equal(rows[0].progress, 1)
      assert.ok(
        !['pausedUP', 'stoppedUP'].includes(rows[0].state),
        'Torrent must still be seeding before release',
      )
      await q('torrents/stop', { hashes: rows[0].hash })
    }
  } else if (type === 'deluge') {
    password = 'deluge'
    const rpc = async (method, params = []) => {
      const { stdout } = await docker(
        'exec',
        clientName,
        'curl',
        '--fail',
        '--silent',
        '--show-error',
        '--max-time',
        '5',
        '--cookie',
        '/tmp/matrix.cookies',
        '--cookie-jar',
        '/tmp/matrix.cookies',
        '--header',
        'Content-Type: application/json',
        '--data',
        JSON.stringify({ method, params, id: 1 }),
        'http://127.0.0.1:8112/json',
      )
      const r = JSON.parse(stdout)
      if (r.error) throw Error(JSON.stringify(r.error))
      return r.result
    }
    await until(() => rpc('auth.login', ['deluge']), 'Deluge login')
    const hosts = await rpc('web.get_hosts')
    await until(async () => {
      await rpc('web.connect', [hosts[0][0]])
      return rpc('web.connected')
    }, 'Deluge daemon connected')
    await rpc('core.set_config', [
      {
        dht: false,
        lsd: false,
        upnp: false,
        natpmp: false,
        utpex: false,
      },
    ])
    await rpc('core.enable_plugin', ['Label'])
    inspect = async () =>
      Object.values(
        (await rpc('web.update_ui', [['state', 'message', 'progress', 'save_path'], {}])).torrents,
      )
  } else if (usenet) {
    const call = async () => {
      const args = sab
        ? ['http://127.0.0.1:8081/api?mode=history&output=json&apikey=' + apiKey]
        : [
            '--user',
            `${username}:${password}`,
            '--header',
            'Content-Type: application/json',
            '--data',
            JSON.stringify({
              method: 'history',
              params: [false],
              id: 1,
            }),
            'http://127.0.0.1:6789/jsonrpc',
          ]
      const { stdout } = await docker(
        'exec',
        clientName,
        'curl',
        '--fail',
        '--silent',
        '--show-error',
        '--max-time',
        '5',
        ...args,
      )
      const r = JSON.parse(stdout)
      return sab ? r.history.slots : r.result
    }
    await until(async () => Array.isArray(await call()), `${type} API ready`)
    inspect = call
  } else {
    let session = ''
    const rpc = async (method, args = {}) => {
      const req = JSON.stringify({ method, arguments: args })
      const { stdout } = await docker(
        'exec',
        clientName,
        'curl',
        '--silent',
        '--show-error',
        '--max-time',
        '5',
        '-i',
        '-H',
        `X-Transmission-Session-Id: ${session}`,
        '-H',
        'Content-Type: application/json',
        '--data',
        req,
        'http://127.0.0.1:9091/transmission/rpc',
      )
      const found = /X-Transmission-Session-Id:\s*([^\r\n]+)/i.exec(stdout)
      if (stdout.includes('409 Conflict') && found) {
        session = found[1]
        return rpc(method, args)
      }
      const result = JSON.parse(stdout.split(/\r?\n\r?\n/).at(-1))
      assert.equal(result.result, 'success', JSON.stringify(result))
      return result.arguments
    }
    await until(async () => {
      await rpc('session-set', {
        'dht-enabled': false,
        'pex-enabled': false,
        'lpd-enabled': false,
        'port-forwarding-enabled': false,
        'download-dir': remote,
        seedRatioLimited: false,
        'idle-seeding-limit-enabled': false,
      })
      return true
    }, 'Transmission RPC ready')
    inspect = async () =>
      (
        await rpc('torrent-get', {
          fields: [
            'id',
            'name',
            'percentDone',
            'status',
            'downloadDir',
            'hashString',
            'uploadRatio',
            'seedRatioMode',
            'seedRatioLimit',
          ],
        })
      ).torrents
    setSeedRatioLimit = async (limit) => {
      const rows = await inspect()
      assert.equal(rows.length, 1)
      await rpc('torrent-set', {
        ids: [rows[0].id],
        seedRatioMode: limit === null ? 2 : 1,
        ...(limit === null ? {} : { seedRatioLimit: limit }),
        seedIdleMode: 2,
      })
      await until(async () => {
        const current = (await inspect())[0]
        if (!current || current.seedRatioMode !== (limit === null ? 2 : 1)) return false
        if (limit !== null) {
          assert.equal(current.seedRatioLimit, limit)
          assert.ok(current.uploadRatio < limit, 'Fixture ratio must remain below its limit')
        }
        return true
      }, 'Transmission effective ratio limit')
    }
    releaseSource = async () => {
      const rows = await inspect()
      assert.equal(rows.length, 1)
      assert.equal(rows[0].percentDone, 1)
      assert.equal(rows[0].status, 6, 'Torrent must still be seeding before release')
      await rpc('torrent-stop', { ids: [rows[0].id] })
    }
  }
  const client = {
    id: `matrix-${type}`,
    name: title,
    type,
    host: '127.0.0.1',
    port,
    username,
    password,
    isEnabled: true,
    downloadPath: remote,
    removeCompletedDownloads: 'none',
    settings: { category: 'listenarr', ...(sab ? { apiKey } : {}) },
  }
  return { client, inspect, usenet, sab, releaseSource, setSeedRatioLimit }
}
