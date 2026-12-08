import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { desiredLabels, labelChanges, reconcile, githubApi, labels } from './contributor-workflow.mjs'

const pr = (overrides = {}) => ({ number: 1, state: 'open', draft: false, user: { id: 10, type: 'User', login: 'contributor' }, base: { ref: 'canary' }, head: { sha: 'head' }, labels: [], ...overrides })
const review = (state, overrides = {}) => ({ id: 1, user: { id: 20, type: 'User' }, author_association: 'MEMBER', commit_id: 'head', submitted_at: '2026-01-01T09:00:00Z', state, ...overrides })
const tags = (...list) => list.map(name => ({ name }))
const parked = pr({ number: 2, state: 'closed', labels: tags('deferred') })

test('draft, ready, requested changes, new commits, dismissal and approval', () => {
  assert.deepEqual(desiredLabels(pr(), [], []), ['awaiting-maintainer'])
  assert.deepEqual(desiredLabels(pr({ draft: true }), [], []), ['awaiting-contributor'])
  assert.deepEqual(desiredLabels(pr(), [review('CHANGES_REQUESTED')], []), ['awaiting-contributor'])
  assert.deepEqual(desiredLabels(pr(), [review('CHANGES_REQUESTED', { commit_id: 'old' })], []), ['awaiting-maintainer'])
  for (const state of ['APPROVED', 'DISMISSED']) {
    assert.deepEqual(desiredLabels(pr(), [review(state, { id: 2 }), review('CHANGES_REQUESTED')], []), ['awaiting-maintainer'])
  }
  assert.deepEqual(desiredLabels(pr(), [review('CHANGES_REQUESTED'), review('COMMENTED', { id: 2 })], []), ['awaiting-contributor'])
})

test('external and self reviews cannot set contributor action; other blocking reviewers still count', () => {
  assert.deepEqual(desiredLabels(pr(), [review('CHANGES_REQUESTED', { author_association: 'NONE' }), review('CHANGES_REQUESTED', { user: pr().user })], []), ['awaiting-maintainer'])
  assert.deepEqual(desiredLabels(pr(), [review('CHANGES_REQUESTED'), review('APPROVED', { id: 2, user: { id: 30, type: 'User' } })], []), ['awaiting-contributor'])
})

test('decisive reviews follow submission time, independent of ID and response order', () => {
  const earlier = review('CHANGES_REQUESTED', { id: 200 })
  const later = review('APPROVED', { id: 100, submitted_at: '2026-01-01T09:30:00Z' })
  const pending = review('PENDING', { id: 300, submitted_at: undefined })
  for (const reviews of [[earlier, later, pending], [later, pending, earlier]]) {
    assert.deepEqual(desiredLabels(pr(), reviews, []), ['awaiting-maintainer'])
    assert.deepEqual(desiredLabels(pr(), reviews.map(r => r === later ? { ...r, state: 'DISMISSED' } : r), []), ['awaiting-maintainer'])
    assert.deepEqual(desiredLabels(pr(), [...reviews, review('CHANGES_REQUESTED', { user: { id: 30, type: 'User' } })], []), ['awaiting-contributor'])
  }
  assert.deepEqual(desiredLabels(pr(), [{ ...earlier, state: 'APPROVED' }, { ...later, state: 'CHANGES_REQUESTED' }], []), ['awaiting-contributor'])
})

test('equal submission times use review ID as a deterministic tie-breaker', () => {
  const approval = review('APPROVED', { id: 1 })
  const changes = review('CHANGES_REQUESTED', { id: 2 })
  for (const reviews of [[approval, changes], [changes, approval]]) {
    assert.deepEqual(desiredLabels(pr(), reviews, []), ['awaiting-contributor'])
  }
})

test('invalid decisive review timestamps fail rather than silently choosing a misleading label', () => {
  for (const submitted_at of [undefined, null, 'invalid']) {
    assert.throws(() => desiredLabels(pr(), [review('CHANGES_REQUESTED', { submitted_at })], []), /valid submission timestamp/)
  }
})

test('backlog is informational, identity-based, excludes self and respects explicit exception', () => {
  assert.deepEqual(desiredLabels(pr(), [], [parked]), ['awaiting-maintainer', 'deferred-backlog'])
  assert.deepEqual(desiredLabels(pr({ labels: tags('maintainer-approved') }), [], [parked]), ['awaiting-maintainer'])
  assert.deepEqual(desiredLabels(pr(), [], [pr({ state: 'closed' }), { ...parked, user: { id: 99 } }]), ['awaiting-maintainer'])
  assert.deepEqual(desiredLabels(pr({ user: { type: 'Bot', login: 'dependabot[bot]' } }), [], [parked]), [])
  assert.deepEqual(desiredLabels(pr({ state: 'closed' }), [], [parked]), [])
})

test('label diff preserves manual labels and is idempotent', () => {
  const p = pr({ labels: tags('patch', 'p1', 'deferred', 'awaiting-contributor') })
  assert.deepEqual(labelChanges(p, ['awaiting-maintainer']), { add: ['awaiting-maintainer'], remove: ['awaiting-contributor', 'deferred'] })
  assert.deepEqual(labelChanges(pr({ labels: tags('patch', 'awaiting-maintainer') }), ['awaiting-maintainer']), { add: [], remove: [] })
  assert.deepEqual(labelChanges({ ...p, state: 'closed' }, []), { add: [], remove: ['awaiting-contributor'] })
})

test('reconciliation confirms deferred PRs, ignores merged/superseded and never closes work', async () => {
  const open = pr({ labels: tags('patch', 'awaiting-contributor') })
  const closed = { ...parked, labels: tags('deferred', 'awaiting-maintainer') }
  const merged = { ...parked, number: 3, merged_at: 'now' }
  const superseded = { ...parked, number: 4, labels: tags('deferred', 'superseded') }
  const issue = p => ({ ...p, pull_request: {} })
  const writes = []
  const api = {
    pages: async path => {
      if (path === '/labels') return tags(...Object.keys(labels))
      if (path === '/issues?state=closed&labels=deferred') return [issue(closed), issue(merged), issue(superseded), { ...closed, number: 5 }]
      if (path === '/pulls?state=open') return [open]
      if (path === '/issues?state=closed&labels=awaiting-maintainer') return [issue(closed)]
      return []
    },
    request: async (method, path, body) => {
      if (method === 'GET') return { '/pulls/1': open, '/pulls/2': closed, '/pulls/3': merged }[path]
      writes.push([method, path, body])
    },
  }
  const summary = []
  await reconcile(api, undefined, line => summary.push(line))
  assert.deepEqual(writes, [
    ['POST', '/issues/1/labels', { labels: ['awaiting-maintainer', 'deferred-backlog'] }],
    ['DELETE', '/issues/1/labels/awaiting-contributor', undefined],
    ['DELETE', '/issues/2/labels/awaiting-maintainer', undefined],
  ])
  assert.deepEqual(summary, ['PR #1: deferred work #2 (informational)'])
})

test('API pagination follows full pages and errors are not treated as empty', async () => {
  const calls = []
  const api = githubApi({ root: 'https://api.github.com/repos/example/repo', token: 'test', fetcher: async url => {
    calls.push(url)
    return { ok: true, status: 200, json: async () => url.endsWith('page=1') ? Array(100).fill(1) : [2] }
  } })
  assert.equal((await api.pages('/issues?state=closed')).length, 101)
  assert.equal(calls.length, 2)
  const bad = githubApi({ root: 'https://api.github.com', token: 'test', fetcher: async () => ({ ok: false, status: 403 }) })
  await assert.rejects(bad.pages('/labels'), { status: 403 })
})

test('production CLI reconciles out-of-order submissions over HTTP and is idempotent', async () => {
  const open = pr({ labels: tags('no-release', 'awaiting-contributor') })
  const reviews = [
    review('CHANGES_REQUESTED', { id: 200 }),
    review('APPROVED', { id: 100, submitted_at: '2026-01-01T09:30:00Z' }),
  ]
  const writes = []
  const errors = []
  const root = '/repos/example/repo'
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer test-token')
      const path = new URL(req.url, 'http://127.0.0.1').pathname
      let result
      if (req.method === 'GET' && path === root + '/labels') result = tags(...Object.keys(labels))
      else if (req.method === 'GET' && path === root + '/issues') result = []
      else if (req.method === 'GET' && path === root + '/pulls/1') result = open
      else if (req.method === 'GET' && path === root + '/pulls/1/reviews') result = reviews
      else if (req.method === 'POST' && path === root + '/issues/1/labels') {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        const body = JSON.parse(Buffer.concat(chunks).toString())
        writes.push(['POST', body.labels])
        open.labels.push(...tags(...body.labels))
        result = open.labels
      } else if (req.method === 'DELETE' && path === root + '/issues/1/labels/awaiting-contributor') {
        writes.push(['DELETE', 'awaiting-contributor'])
        open.labels = open.labels.filter(label => label.name !== 'awaiting-contributor')
        result = open.labels
      } else throw new Error('Unexpected request: ' + req.method + ' ' + path)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(result))
    } catch (error) {
      errors.push(error)
      res.writeHead(500)
      res.end()
    }
  })
  const dir = await mkdtemp(join(tmpdir(), 'contributor-workflow-'))
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const event = join(dir, 'event.json')
    await writeFile(event, JSON.stringify({ pull_request: { number: 1 } }))
    const run = () => promisify(execFile)(process.execPath, [fileURLToPath(new URL('./contributor-workflow.mjs', import.meta.url))], {
      timeout: 15000,
      env: { ...process.env, GH_TOKEN: 'test-token', GITHUB_EVENT_PATH: event, GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port, GITHUB_REPOSITORY: 'example/repo', GITHUB_STEP_SUMMARY: '' },
    })
    await run()
    assert.deepEqual(open.labels, tags('no-release', 'awaiting-maintainer'))
    assert.deepEqual(writes, [['POST', ['awaiting-maintainer']], ['DELETE', 'awaiting-contributor']])
    await run()
    assert.equal(writes.length, 2)
    assert.deepEqual(errors, [])
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})
