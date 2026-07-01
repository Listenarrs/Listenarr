import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'

// Execute the emitted worker against an in-memory precache. A user can accept
// a waiting version from a dialog that opened before the next install began.
async function checkActivation(worker) {
  const location = new URL('https://listenarr.test/')
  const registration = { scope: location.href, installing: null, waiting: null }
  const listeners = []
  const nextChunk = new URL('assets/next.js', location).href
  const entries = new Set([nextChunk])
  const cache = {
    keys: async () => Array.from(entries, (url) => new Request(url)),
    delete: async ({ url }) => entries.delete(url),
  }
  const scope = {
    URL,
    Request,
    Response,
    Headers,
    location,
    registration,
    clients: { claim: async () => {} },
    caches: { open: async () => cache },
    addEventListener(type, handler) {
      if (type === 'activate') listeners.push(handler)
    },
  }
  scope.self = scope
  runInNewContext(worker, scope)
  async function activate() {
    const work = []
    for (const handler of listeners) handler({ waitUntil: (promise) => work.push(promise) })
    await Promise.all(work)
  }

  registration.installing = {}
  await activate()
  assert.ok(entries.has(nextChunk), 'the next worker is still populating this cache')
  registration.installing = null
  registration.waiting = {}
  await activate()
  assert.ok(entries.has(nextChunk), 'the newer worker is waiting to activate')
  registration.waiting = null
  await activate()
  assert.ok(!entries.has(nextChunk), 'the last worker must still prune obsolete files')
}

for (const mode of ['production', 'analysis']) {
  test(`${mode} build handles debug output correctly`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'listenarr-build-'))
    try {
      const entry = join(root, 'entry.js')
      await writeFile(
        entry,
        'console.log("listenarr-debug-marker"); debugger; window.listenarrBuildControl = "kept";',
      )
      // Workbox precaches the emitted shell and chunks from disk.
      await writeFile(
        join(root, 'index.html'),
        '<html><head></head><body><script type="module" src="/entry.js"></script></body></html>',
      )
      const result = await build({
        configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
        root,
        mode,
        logLevel: 'silent',
      })
      const worker = await readFile(join(root, 'dist/sw.js'), 'utf8')
      await checkActivation(worker)
      const shell = await readFile(join(root, 'dist/index.html'))
      const integrity = 'sha384-' + createHash('sha384').update(shell).digest('base64')
      assert.ok(worker.includes(integrity), 'the build must pin the bytes of the app shell')
      const cached = new Set(
        Array.from(worker.matchAll(/\burl["']?:\s*['"]([^'"]+)['"]/g), ([, url]) => url),
      )
      assert.ok(cached.has('index.html'))
      const outputs = Array.isArray(result) ? result : [result]
      const chunks = outputs
        .flatMap((output) => output.output)
        .filter((output) => output.type === 'chunk')
      assert.ok(chunks.length > 0)
      for (const chunk of chunks) {
        assert.ok(cached.has(chunk.fileName), chunk.fileName)
        const content = await readFile(join(root, 'dist', chunk.fileName))
        assert.ok(
          worker.includes('sha384-' + createHash('sha384').update(content).digest('base64')),
        )
      }
      const code = chunks.map((output) => output.code).join('\n')

      assert.ok(code.includes('listenarrBuildControl'))
      assert.equal(code.includes('listenarr-debug-marker'), mode === 'analysis')
      if (mode === 'production') assert.doesNotMatch(code, /\bdebugger\b/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
}
