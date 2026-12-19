import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import makeFetchCookie from 'fetch-cookie'
import nodeFetch from 'node-fetch'
import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr'
import definitions from './diagnostic-events.json' with { type: 'json' }
import { serializeDiagnostic, createDiagnosticLogger } from './diagnostics.js'
import { createBotFetch, createBotHubOptions, isListenarrApiUrl } from './api-fetch.js'

test('every manifest event accepts only its approved typed fields', () => {
  for (const [event, definition] of Object.entries(definitions)) {
    const fields = Object.fromEntries(Object.entries(definition.fields).map(([name, type]) => [
      name, type === 'bool' ? true : type === 'status' ? 403 : 2
    ]))
    assert.deepEqual(JSON.parse(serializeDiagnostic(event, fields)), { version: 1, event, fields })
    assert.equal(serializeDiagnostic(event, { ...fields, token: 'credential-marker' }), null)
    for (const field of Object.keys(fields)) {
      assert.equal(serializeDiagnostic(event, { ...fields, [field]: 'credential-marker' }), null)
    }
  }
  assert.equal(serializeDiagnostic('credential-marker'), null)
  assert.equal(serializeDiagnostic('discord.commands.registration_failed', { statusCode: 600 }), null)
  assert.equal(serializeDiagnostic('discord.session.cleanup_completed', { count: -1, remaining: 0 }), null)
  assert.equal(serializeDiagnostic('discord.session.cleanup_completed', { count: 1.5, remaining: 0 }), null)
  assert.equal(serializeDiagnostic('discord.commands.registering', { guild: 1 }), null)
})

test('API key is attached only to Listenarr API URLs, never to avatar URLs', async () => {
  const requests = []
  const baseFetch = async (url, opts = {}) => {
    requests.push({ url: String(url), headers: opts?.headers })
    return { ok: true }
  }

  let baseUrl = 'http://localhost:4545'
  const { fetch, fetchPublic } = createBotFetch({
    baseFetch,
    apiKey: 'credential-marker',
    getApiBaseUrl: () => baseUrl
  })

  await fetch('http://localhost:4545/api/v1/search/title?query=x')
  await fetch('https://avatar-host.example/avatar.png')
  await fetchPublic('https://avatar-host.example/avatar.png')
  await fetch('http://localhost:4545/api/v1/search/title?query=x', { headers: { 'X-Api-Key': 'explicit-key' } })

  baseUrl = 'https://listenarr.example.com/app'
  await fetch('https://listenarr.example.com/app/api/v1/configuration/settings')
  await fetch('https://listenarr.example.com/other')

  assert.equal(requests[0].headers['X-Api-Key'], 'credential-marker')
  assert.equal(requests[1].headers, undefined)
  assert.equal(requests[2].headers, undefined)
  assert.equal(requests[3].headers['X-Api-Key'], 'explicit-key')
  assert.equal(requests[4].headers['X-Api-Key'], 'credential-marker')
  assert.equal(requests[5].headers, undefined)
  assert.equal(isListenarrApiUrl('https://listenarr.example.com/avatar.png', 'https://listenarr.example.com'), false)
})

async function listen(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  }))
  return `http://127.0.0.1:${server.address().port}`
}

test('authenticated API requests stop at redirects and public requests follow without the API key', async t => {
  const externalRequests = []
  const external = await listen(t, (req, res) => {
    externalRequests.push({ url: req.url, key: req.headers['x-api-key'] })
    res.end('public response')
  })
  const backendRequests = []
  const backend = await listen(t, (req, res) => {
    backendRequests.push({ url: req.url, key: req.headers['x-api-key'], method: req.method })
    if (req.url === '/api/healthy') {
      res.end('authenticated response')
      return
    }

    const status = req.url === '/api/submit' ? 307 : req.url === '/api/permanent' ? 308 : 302
    const location = req.url === '/api/same-origin' ? '/api/healthy' : external + '/target'
    res.writeHead(status, { Location: location }).end()
  })
  const { fetch, fetchPublic } = createBotFetch({
    baseFetch: makeFetchCookie(nodeFetch),
    apiKey: 'synthetic-bot-api-key',
    getApiBaseUrl: () => backend
  })

  const healthy = await fetch(backend + '/api/healthy')
  assert.equal(await healthy.text(), 'authenticated response')

  for (const [url, status, opts] of [
    ['/api/temporary', 302, { redirect: 'follow' }],
    ['/api/same-origin', 302, {}],
    ['/api/submit', 307, { method: 'POST', body: 'fixture', headers: { 'X-API-Key': 'synthetic-explicit-key' } }],
    ['/api/permanent', 308, {}]
  ]) {
    const response = await fetch(backend + url, opts)
    assert.equal(response.status, status)
    assert.equal(response.redirected, false)
    await response.text()
  }
  assert.deepEqual(externalRequests, [])
  assert.deepEqual(backendRequests, [
    { url: '/api/healthy', key: 'synthetic-bot-api-key', method: 'GET' },
    { url: '/api/temporary', key: 'synthetic-bot-api-key', method: 'GET' },
    { url: '/api/same-origin', key: 'synthetic-bot-api-key', method: 'GET' },
    { url: '/api/submit', key: 'synthetic-explicit-key', method: 'POST' },
    { url: '/api/permanent', key: 'synthetic-bot-api-key', method: 'GET' }
  ])

  const avatar = await fetchPublic(backend + '/avatar')
  assert.equal(await avatar.text(), 'public response')
  assert.equal(avatar.redirected, true)
  assert.equal(backendRequests.at(-1).key, undefined)
  assert.deepEqual(externalRequests, [{ url: '/target', key: undefined }])
})

test('SignalR sends the key to the configured hub and rejects HTTP and negotiate redirects', async t => {
  const externalRequests = []
  const external = await listen(t, (req, res) => {
    externalRequests.push(req.url)
    res.writeHead(401).end()
  })
  const hubRequests = []
  let useHttpRedirect = true
  const origin = await listen(t, (req, res) => {
    hubRequests.push({ path: new URL(req.url, 'http://fixture').pathname, key: req.headers['x-api-key'] })
    if (useHttpRedirect) {
      res.writeHead(307, { Location: external + '/hub/negotiate' }).end()
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ url: external + '/hub' }))
    }
  })
  const url = origin + '/hubs/settings'
  for (const expected of [/SignalR request failed/, /negotiate redirects are disabled/]) {
    const options = createBotHubOptions(makeFetchCookie(nodeFetch), url, 'synthetic-hub-api-key')
    const connection = new HubConnectionBuilder().withUrl(url, options).configureLogging(LogLevel.None).build()
    await assert.rejects(connection.start(), expected)
    await connection.stop()
    useHttpRedirect = false
  }
  assert.deepEqual(externalRequests, [])
  assert.deepEqual(hubRequests, Array.from({ length: 2 }, () => ({
    path: '/hubs/settings/negotiate', key: 'synthetic-hub-api-key'
  })))
})

test('console and both file sinks retain safe diagnostics and reject secret content', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'listenarr-bot-diagnostics-'))
  const entries = []
  const output = Object.fromEntries(['log', 'warn', 'error'].map(level => [
    level, line => entries.push({ level, line })
  ]))
  try {
    const emit = createDiagnosticLogger({ directory, output })
    assert.equal(emit('discord.session.cleanup_completed', { count: 4, remaining: 1 }), true)
    assert.equal(emit('discord.search.http_failed', { statusCode: 403 }), true)
    assert.equal(emit('discord.commands.registration_failed', { statusCode: 401 }), true)
    assert.equal(emit('discord.search.http_failed', { statusCode: 'credential-marker' }), false)
    assert.equal(emit('discord.session.cleanup_completed', { count: 4, remaining: 1, session: 'credential-marker' }), false)
    assert.equal(emit('credential-marker'), false)
    assert.ok(entries.some(({ level, line }) => level === 'error' && line.includes('"statusCode":401')))
    assert.ok(entries.some(({ level, line }) => level === 'warn' && line.includes('"statusCode":403')))
    const session = fs.readFileSync(path.join(directory, 'bot-session.log'), 'utf8')
    const search = fs.readFileSync(path.join(directory, 'bot-search-errors.log'), 'utf8')
    assert.ok(session.includes('"count":4,"remaining":1'))
    assert.ok(search.includes('"statusCode":403'))
    assert.ok(![session, search, JSON.stringify(entries)].join('\n').includes('credential-marker'))
    assert.equal(search.trim().split('\n').length, 1)
    assert.equal(session.trim().split('\n').length, 1)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
