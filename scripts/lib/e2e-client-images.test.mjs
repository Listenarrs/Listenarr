import assert from 'node:assert/strict'
import { test } from 'node:test'
import { delugeImage, qbitImage, ensureClientImage, prepareClientImages } from './e2e-client-images.mjs'

const missing = Object.assign(new Error('inspect failed'), { stderr: 'Error response from daemon: No such image' })
const throttled = Object.assign(new Error('pull failed'), { stderr: 'Error response from daemon: toomanyrequests: retry-after: 1.170217ms, allowed: 44000/minute' })

function fixture(pullErrors = [], initialImages = []) {
  const images = new Set(initialImages)
  const commands = []
  const waits = []
  const warnings = []
  const options = {
    run: async (args) => {
      commands.push(args)
      if (args[0] === 'image') {
        if (!images.has(args[2])) throw missing
      } else {
        assert.equal(args[0], 'pull')
        const error = pullErrors.shift()
        if (error) throw error
        images.add(args[1])
      }
    },
    sleep: async (ms) => { waits.push(ms) },
    warn: (message) => { warnings.push(message) },
  }
  return { options, images, commands, waits, warnings }
}

test('a cached pinned image never contacts the registry', async () => {
  const f = fixture([], [delugeImage])
  await ensureClientImage(delugeImage, f.options)
  assert.deepEqual(f.commands, [['image', 'inspect', delugeImage]])
  assert.deepEqual(f.waits, [])
})

test('prepares both exact pinned images sequentially and reuses them on subsequent calls', async () => {
  const f = fixture()
  await prepareClientImages(f.options)
  await prepareClientImages(f.options)
  assert.deepEqual(f.commands, [
    ['image', 'inspect', delugeImage], ['pull', delugeImage],
    ['image', 'inspect', qbitImage], ['pull', qbitImage],
    ['image', 'inspect', delugeImage], ['image', 'inspect', qbitImage],
  ])
})

test('rate limits retry with increasing delays and preserve the pinned reference', async () => {
  const f = fixture([throttled, throttled])
  await ensureClientImage(qbitImage, f.options)
  assert.deepEqual(f.waits, [5000, 10000])
  assert.equal(f.warnings.length, 2)
  assert.deepEqual(f.commands.filter(args => args[0] === 'pull'), Array.from({ length: 3 }, () => ['pull', qbitImage]))
})

test('a pull completed elsewhere during backoff avoids a redundant retry', async () => {
  const f = fixture([throttled])
  f.options.sleep = async () => { f.images.add(delugeImage) }
  await ensureClientImage(delugeImage, f.options)
  assert.deepEqual(f.commands, [['image', 'inspect', delugeImage], ['pull', delugeImage], ['image', 'inspect', delugeImage]])
})

test('persistent throttling stops after five pulls and preserves the final error', async () => {
  const f = fixture(Array(5).fill(throttled))
  await assert.rejects(ensureClientImage(qbitImage, f.options), error => error === throttled)
  assert.deepEqual(f.waits, [5000, 10000, 20000, 40000])
  assert.equal(f.commands.filter(args => args[0] === 'pull').length, 5)
})

test('permanent pull errors fail immediately without retrying or changing the digest', async () => {
  const denied = Object.assign(new Error('pull denied'), { stderr: 'manifest unknown' })
  const f = fixture([denied])
  await assert.rejects(ensureClientImage(delugeImage, f.options), error => error === denied)
  assert.deepEqual(f.commands, [['image', 'inspect', delugeImage], ['pull', delugeImage]])
  assert.deepEqual(f.waits, [])
})

test('Docker daemon errors during inspection are not treated as cache misses', async () => {
  const unavailable = Object.assign(new Error('inspect failed'), { stderr: 'Cannot connect to the Docker daemon' })
  const commands = []
  await assert.rejects(ensureClientImage(qbitImage, {
    run: async args => { commands.push(args); throw unavailable },
  }), error => error === unavailable)
  assert.deepEqual(commands, [['image', 'inspect', qbitImage]])
})
