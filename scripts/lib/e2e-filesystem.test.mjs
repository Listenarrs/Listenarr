import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { caseProbeScript, fixtureRootRequest, probeFixtureCaseSensitivity } from './e2e-filesystem.mjs'

test('seed requests probe each individual root and preserve explicit modes including Auto', () => {
  const paths = ['/e2e/import', '/e2e/second', '/e2e/empty', '/e2e/library']
  const probed = []
  for (const [index, path] of paths.entries()) {
    const root = { name: `Root ${index}`, path, isDefault: index === 0 }
    const mode = index % 2 + 1
    assert.deepEqual(fixtureRootRequest('stack', root, (container, target) => {
      assert.equal(container, 'stack')
      probed.push(target)
      return mode
    }), { ...root, caseSensitivityMode: mode })
  }
  assert.deepEqual(probed, paths)
  for (const mode of [0, 1, 2]) {
    assert.equal(fixtureRootRequest('stack', { name: 'explicit', path: paths[0], caseSensitivityMode: mode }, () => assert.fail('Unexpected probe')).caseSensitivityMode, mode)
  }
})

test('probes each actual root inside the selected container as the fixture user', () => {
  for (const [result, mode] of [['sensitive', 1], ['insensitive', 2]]) {
    assert.equal(probeFixtureCaseSensitivity('fixture-stack', '/e2e/empty', (command, args, options) => {
      assert.equal(command, 'docker')
      assert.deepEqual(args, ['exec', '--user', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, 'fixture-stack', 'sh', '-c', caseProbeScript, 'listenarr-case-probe', '/e2e/empty'])
      assert.equal(options.encoding, 'utf8')
      assert.equal(options.timeout, 30_000)
      return `${result}\n`
    }), mode)
  }
})

test('rejects roots outside the generated fixture mount before invoking Docker', () => {
  for (const path of ['/etc', '/e2e/../config', '/e2e', '/e2e/import/nested', 'C:\\e2e\\empty']) {
    assert.throws(() => probeFixtureCaseSensitivity('fixture-stack', path, () => assert.fail('Docker invoked')), /seeded \/e2e root/)
  }
})

test('unexpected, ambiguous, and failed probes cannot silently choose a mode', () => {
  for (const output of ['', 'unknown', 'sensitive\ninsensitive', 'constructor']) {
    assert.throws(() => probeFixtureCaseSensitivity('fixture-stack', '/e2e/empty', () => output), /Could not establish filesystem case sensitivity.*\/e2e\/empty/)
  }
  const cause = new Error('mount unavailable')
  assert.throws(() => probeFixtureCaseSensitivity('fixture-stack', '/e2e/empty', () => { throw cause }), (error) => error.cause === cause && error.message.includes('mount unavailable'))
})

test('real shell probe cleans an empty directory and preserves unrelated files', { skip: process.platform !== 'linux' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'listenarr-case-test-'))
  try {
    const probe = () => execFileSync('sh', ['-c', caseProbeScript, 'test', directory], { encoding: 'utf8' }).trim()
    writeFileSync(join(directory, 'KnownCase.txt'), 'fixture')
    const expected = existsSync(join(directory, 'knowncase.txt')) ? 'insensitive' : 'sensitive'
    rmSync(join(directory, 'KnownCase.txt'))
    const result = probe()
    assert.equal(result, expected)
    assert.deepEqual(readdirSync(directory), [])
    writeFileSync(join(directory, 'Unrelated.txt'), 'do not remove')
    assert.equal(probe(), result)
    assert.deepEqual(readdirSync(directory), ['Unrelated.txt'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('real shell probe rejects a symlink root without writing through it', { skip: process.platform !== 'linux' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'listenarr-case-link-'))
  try {
    const target = mkdtempSync(join(directory, 'target-'))
    const link = join(directory, 'linked')
    symlinkSync(target, link, 'dir')
    assert.throws(() => execFileSync('sh', ['-c', caseProbeScript, 'test', link], { stdio: 'pipe' }))
    assert.deepEqual(readdirSync(target), [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('real shell probe removes its temporary file on a stat failure', { skip: process.platform !== 'linux' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'listenarr-case-failure-'))
  try {
    // Intercept stat only; mktemp and cleanup still operate on the actual directory.
    const script = `stat() { return 1; }\n${caseProbeScript}`
    assert.throws(() => execFileSync('sh', ['-c', script, 'test', directory], { stdio: 'pipe' }))
    assert.deepEqual(readdirSync(directory), [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('real shell probe removes both temporary files on a second stat failure', { skip: process.platform !== 'linux' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'listenarr-case-failure-'))
  try {
    // Force the alternate lookup to fail only after the original was measured.
    const script = `stat() { case "$4" in *case-probe-A-*) return 1;; *) command stat "$@";; esac; }\n${caseProbeScript}`
    assert.throws(() => execFileSync('sh', ['-c', script, 'test', directory], { stdio: 'pipe' }))
    assert.deepEqual(readdirSync(directory), [])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
