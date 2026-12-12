import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clientImages, fixtureImage, planMatrix } from './plan.mjs'

test('the baseline matrix exercises all five clients on both storage layouts', () => {
  const cases = planMatrix()
  assert.equal(cases.length, 10)
  assert.deepEqual(
    new Set(cases.map((row) => row.client)),
    new Set(['qbittorrent', 'transmission', 'deluge', 'sabnzbd', 'nzbget']),
  )
  assert.ok(cases.every((row) => row.phase === 'none'))
  assert.equal(new Set(cases.map((row) => JSON.stringify(row))).size, 10)
})

test('full recovery matrix exercises each client, layout and crash boundary exactly once', () => {
  const cases = planMatrix({ phase: 'all' })
  assert.equal(cases.length, 30)
  assert.equal(new Set(cases.map((row) => JSON.stringify(row))).size, 30)
  for (const client of Object.keys(clientImages)) {
    for (const volume of ['same', 'cross']) {
      assert.deepEqual(
        cases
          .filter((row) => row.client === client && row.volume === volume)
          .map((row) => row.phase),
        ['none', 'before', 'after'],
      )
    }
  }
})

test('individual repro cases are selectable and invalid selections fail before starting Docker', () => {
  assert.deepEqual(planMatrix({ client: 'qbittorrent', volume: 'same', phase: 'before' }), [
    { client: 'qbittorrent', volume: 'same', phase: 'before' },
  ])
  for (const key of ['client', 'volume', 'phase'])
    assert.throws(() => planMatrix({ [key]: 'invalid' }), new RegExp(`Invalid --${key}`))
})

test('all fixture images are pinned to immutable digests', () => {
  for (const image of [...Object.values(clientImages), fixtureImage])
    assert.match(image, /@sha256:[a-f0-9]{64}$/)
})

test('hosted and cleanup selections reject unsupported combinations before Docker startup', () => {
  assert.equal(planMatrix({ hosted: true }).length, 10)
  assert.equal(
    planMatrix({ hosted: true, client: 'nzbget', cleanup: 'remove_and_delete', action: 'move' })
      .length,
    2,
  )
  assert.throws(() => planMatrix({ hosted: true, phase: 'before' }), /Hosted scenarios require/)
  assert.throws(() => planMatrix({ cleanup: 'remove' }), /Cleanup scenarios require/)
  assert.equal(planMatrix({ hosted: true, cleanup: 'remove' }).length, 10)
  assert.throws(
    () => planMatrix({ hosted: true, client: 'nzbget', action: 'move' }),
    /Move scenarios require/,
  )
  assert.throws(() => planMatrix({ cleanup: 'invalid' }), /Invalid --cleanup/)
  assert.throws(() => planMatrix({ action: 'invalid' }), /Invalid --action/)
})

test('nonzero seed-limit coverage is restricted to hosted torrent cleanup', () => {
  for (const client of ['qbittorrent', 'transmission'])
    assert.equal(
      planMatrix({ client, hosted: true, cleanup: 'remove_and_delete', seedLimit: true }).length,
      2,
    )
  for (const options of [
    { client: 'qbittorrent', hosted: false, cleanup: 'remove' },
    { client: 'qbittorrent', hosted: true, cleanup: 'none' },
    { client: 'deluge', hosted: true, cleanup: 'remove' },
    { client: 'all', hosted: true, cleanup: 'remove' },
  ])
    assert.throws(
      () => planMatrix({ ...options, seedLimit: true }),
      /requires? hosted|Cleanup scenarios require|Seed-limit scenarios require/,
    )
})
