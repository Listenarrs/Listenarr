import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import definitions from './diagnostic-events.json' with { type: 'json' }
import { serializeDiagnostic, createDiagnosticLogger } from './diagnostics.js'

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
