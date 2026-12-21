import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { desiredLabels, labelChanges, reconcile, githubApi, labels } from './contributor-workflow.mjs'

const pr = (overrides = {}) => ({ number: 1, state: 'open', draft: false, user: { id: 10, type: 'User', login: 'contributor' }, base: { ref: 'canary' }, head: { sha: 'head' }, labels: [], ...overrides })
const review = (state, overrides = {}) => ({ id: 1, user: { id: 20, type: 'User' }, author_association: 'MEMBER', commit_id: 'head', submitted_at: '2026-01-01T09:00:00Z', state, ...overrides })
const tags = (...list) => list.map(name => ({ name }))
const parked = pr({ number: 2, state: 'closed', labels: tags('deferred') })

test('production workflow grants label permissions and checks out only the trusted event revision', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/contributor-workflow.yml', import.meta.url), 'utf8')
  assert.match(workflow, /\n  contents: read\r?\n/)
  assert.match(workflow, /\n  issues: write\r?\n/)
  assert.match(workflow, /\n  pull-requests: write\r?\n/)
  const refs = [...workflow.matchAll(/^\s+ref: (.+)$/gm)].map(match => match[1].trim())
  assert.deepEqual(refs, ['${{ github.event.pull_request.base.sha || github.sha }}'])
  assert.doesNotMatch(workflow, /allow-unsafe-pr-checkout/)
  assert.match(workflow, /persist-credentials: false/)
  assert.match(workflow, /pull_request_target:/)
})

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
  assert.deepEqual(labelChanges(p, ['awaiting-maintainer']), { add: ['awaiting-maintainer'], remove: ['awaiting-contributor'] })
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
      if (method === 'GET') return { '/pulls/1': open, '/pulls/2': closed, '/pulls/3': merged, '/pulls/4': superseded }[path]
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
  assert.deepEqual(summary, ['PR #1: deferred work #2 (informational)', 'PRs inspected: 2; updated: 2; unchanged without errors: 0.', 'Deferred backlog: complete.', 'Result: successful.'])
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

test('label identity ignores casing while preserving repository and attached spelling', () => {
  const open = pr({ labels: tags('Deferred', 'No-Release', 'AWAITING-CONTRIBUTOR', 'Maintainer-Approved', 'SUPERSEDED') })
  assert.deepEqual(desiredLabels(open, [], [parked]), ['awaiting-maintainer'])
  assert.deepEqual(labelChanges(open, ['awaiting-maintainer', 'deferred'], new Map([['awaiting-maintainer', 'Awaiting-Maintainer']])), {
    add: ['Awaiting-Maintainer'], remove: ['AWAITING-CONTRIBUTOR'],
  })
  assert.deepEqual(labelChanges(pr({ labels: tags('Awaiting-Maintainer') }), ['awaiting-maintainer']), { add: [], remove: [] })
  assert.deepEqual(labelChanges({ ...open, state: 'closed' }, []), { add: [], remove: ['AWAITING-CONTRIBUTOR'] })
  assert.deepEqual(labelChanges(pr(), ['deferred', 'superseded', 'patch']), { add: [], remove: [] })
})

const httpError = status => Object.assign(new Error('test failure'), { status })

// Stateful fake API for deterministic assertions on discovery and write ownership.
function fixture(pulls, { definitions = tags(...Object.keys(labels)), fail = () => {}, reviewFor = () => [] } = {}) {
  const byNumber = new Map(pulls.map(p => [p.number, p]))
  const writes = [], reads = []
  const api = {
    pages: async path => {
      reads.push(path)
      fail('GET', path)
      if (path === '/labels') return definitions
      if (path === '/pulls?state=open') return pulls.filter(p => p.state === 'open')
      if (path.endsWith('/reviews')) return reviewFor(Number(path.split('/')[2]))
      const label = new URL('http://example.test' + path).searchParams.get('labels')
      return pulls.filter(p => p.state === 'closed' && p.labels.some(l => l.name.toLowerCase() === label.toLowerCase()))
        .map(p => ({ ...p, pull_request: {} }))
    },
    request: async (method, path, body) => {
      if (method === 'GET') reads.push(path)
      fail(method, path, body)
      if (path === '/labels' && method === 'POST') {
        definitions.push({ name: body.name })
        writes.push([method, path, body])
        return body
      }
      const p = byNumber.get(Number(path.split('/')[2]))
      if (method === 'GET') return structuredClone(p)
      writes.push([method, path, body])
      if (method === 'POST') {
        for (const name of body.labels) if (!p.labels.some(l => l.name.toLowerCase() === name.toLowerCase())) p.labels.push({ name })
      } else {
        const name = decodeURIComponent(path.split('/')[4])
        p.labels = p.labels.filter(l => l.name.toLowerCase() !== name.toLowerCase())
      }
    },
  }
  return { api, writes, reads }
}

test('mixed-case definitions and concurrent creation are recognized without renaming labels', async () => {
  const definitions = tags(...Object.keys(labels).filter(n => n !== 'deferred').map(n => n === 'awaiting-maintainer' ? 'Awaiting-Maintainer' : n))
  const open = pr()
  const closed = pr({ number: 2, state: 'closed', labels: tags('DEFERRED') })
  const superseded = pr({ number: 3, state: 'closed', labels: tags('Deferred', 'SUPERSEDED') })
  const exempt = pr({ number: 4, labels: tags('Maintainer-Approved') })
  let collisions = 0
  const { api, writes, reads } = fixture([open, closed, superseded, exempt], {
    definitions,
    fail(method, path, body) {
      if (method === 'POST' && path === '/labels' && body.name === 'deferred') {
        collisions++
        definitions.push({ name: 'Deferred' })
        throw httpError(422)
      }
    },
  })
  await reconcile(api)
  assert.equal(collisions, 1)
  assert.ok(reads.includes('/issues?state=closed&labels=Deferred'))
  assert.deepEqual(open.labels, tags('Awaiting-Maintainer', 'deferred-backlog'))
  assert.deepEqual(exempt.labels, tags('Maintainer-Approved', 'Awaiting-Maintainer'))
  assert.deepEqual(closed.labels, tags('DEFERRED'))
  assert.deepEqual(superseded.labels, tags('Deferred', 'SUPERSEDED'))
  const count = writes.length
  await reconcile(api)
  assert.equal(collisions, 1)
  assert.equal(writes.length, count)
})

test('deferred classification survives closure and reopening during review lookup', async () => {
  const open = pr({ labels: tags('Deferred', 'no-release', 'awaiting-contributor') })
  const other = pr({ number: 2 })
  const { api, writes } = fixture([open, other], {
    reviewFor(number) { if (number === 1) open.state = 'closed'; return [] },
  })
  await reconcile(api)
  assert.equal(open.state, 'closed')
  assert.ok(open.labels.some(l => l.name === 'Deferred'))
  assert.ok(!writes.some(([method, path]) => method === 'DELETE' && path.toLowerCase().endsWith('/deferred')))
  await reconcile(api)
  assert.deepEqual(open.labels, tags('Deferred', 'no-release'))
  assert.ok(other.labels.some(l => l.name === 'deferred-backlog'))
  open.state = 'open'
  // Reopening changes only the derived state, not the manual classification.
  const reopened = fixture([open, other])
  await reconcile(reopened.api)
  assert.ok(open.labels.some(l => l.name === 'Deferred'))
  assert.ok(!other.labels.some(l => l.name === 'deferred-backlog'))
})

test('per-PR review failure preserves review labels, independently updates backlog and continues', async () => {
  const first = pr({ labels: tags('Awaiting-Contributor') })
  const later = pr({ number: 3, user: { id: 30, type: 'User', login: 'other' } })
  const closed = structuredClone(parked)
  const { api } = fixture([first, closed, later], {
    fail(method, path) { if (path === '/pulls/1/reviews') throw httpError(503) },
  })
  const summary = []
  await assert.rejects(reconcile(api, undefined, line => summary.push(line)), /1 failure/)
  assert.deepEqual(first.labels, tags('Awaiting-Contributor', 'deferred-backlog'))
  assert.deepEqual(later.labels, tags('awaiting-maintainer'))
  assert.ok(summary.includes('Deferred backlog: complete.'))
  assert.ok(summary.includes('PR #1 review lookup: HTTP 503'))
  assert.ok(summary.includes('Result: failed with partial progress.'))
})

test('incomplete deferred discovery preserves backlog labels and never adds speculative ones', async () => {
  for (const failedPath of ['/issues?state=closed&labels=deferred', '/pulls/2']) {
    const first = pr({ labels: tags('Deferred-Backlog', 'awaiting-contributor') })
    const later = pr({ number: 3 })
    const closed = structuredClone(parked)
    const { api } = fixture([first, closed, later], {
      fail(method, path) { if (path === failedPath) throw httpError(503) },
    })
    const summary = []
    await assert.rejects(reconcile(api, undefined, line => summary.push(line)), /1 failure/)
    assert.deepEqual(first.labels, tags('Deferred-Backlog', 'awaiting-maintainer'))
    assert.deepEqual(later.labels, tags('awaiting-maintainer'))
    assert.ok(summary.includes('Deferred backlog: incomplete.'))
    assert.ok(summary.includes('Result: failed with partial progress.'))
  }
})

test('partial managed-label writes recover on a later sweep and unrelated PRs are not starved', async () => {
  const first = pr({ labels: tags('deferred', 'awaiting-contributor') })
  const later = pr({ number: 3 })
  let broken = true
  const { api, writes } = fixture([first, later], {
    fail(method, path) { if (broken && method === 'DELETE' && path.includes('/1/')) throw httpError(503) },
  })
  await assert.rejects(reconcile(api), /1 failure/)
  assert.deepEqual(first.labels, tags('deferred', 'awaiting-contributor', 'awaiting-maintainer'))
  assert.deepEqual(later.labels, tags('awaiting-maintainer'))
  broken = false
  await reconcile(api)
  assert.deepEqual(first.labels, tags('deferred', 'awaiting-maintainer'))
  const count = writes.length
  await reconcile(api)
  assert.equal(writes.length, count)
})

test('global permission or rate-limit errors stop processing and are summarized', async () => {
  for (const status of [401, 403, 429]) {
    const first = pr(), later = pr({ number: 3 })
    const { api, reads, writes } = fixture([first, later], {
      fail(method, path) { if (path === '/pulls/1/reviews') throw httpError(status) },
    })
    const summary = []
    await assert.rejects(reconcile(api, undefined, line => summary.push(line)), { status })
    assert.ok(!reads.includes('/pulls/3'))
    assert.deepEqual(writes, [])
    assert.ok(summary.includes('Result: aborted.'))
    assert.ok(summary.includes('PR #1 review lookup: HTTP ' + status))
  }
})

test('rate-limit metadata takes priority over normally recoverable label errors', async () => {
  const limited = status => Object.assign(httpError(status), { rateLimit: 'retry after 60s' })
  const definitions = tags(...Object.keys(labels).filter(n => n !== 'deferred'))
  const create = fixture([pr()], {
    definitions,
    fail(method, path) { if (method === 'POST' && path === '/labels') throw limited(422) },
  })
  await assert.rejects(reconcile(create.api), { status: 422 })
  assert.deepEqual(create.reads, ['/labels'])
  const first = pr({ labels: tags('awaiting-contributor') })
  const remove = fixture([first, pr({ number: 3 })], {
    fail(method) { if (method === 'DELETE') throw limited(404) },
  })
  await assert.rejects(reconcile(remove.api), { status: 404 })
  assert.ok(!remove.reads.includes('/pulls/3'))
})

test('fatal deferred lookup reports incomplete discovery and a later fatal write is recorded', async () => {
  const first = pr({ labels: tags('awaiting-contributor') })
  const closed = structuredClone(parked)
  const discovery = fixture([first, closed], {
    fail(method, path) { if (path === '/pulls/2') throw httpError(403) },
  })
  const discoverySummary = []
  await assert.rejects(reconcile(discovery.api, undefined, line => discoverySummary.push(line)), { status: 403 })
  assert.ok(discoverySummary.includes('Deferred backlog: incomplete.'))
  assert.ok(discoverySummary.includes('PR #2 deferred lookup: HTTP 403'))
  assert.ok(discoverySummary.includes('Result: aborted.'))
  assert.deepEqual(discovery.writes, [])

  const mutation = fixture([first, closed], {
    fail(method, path) {
      if (path === '/pulls/1/reviews') throw httpError(503)
      if (method === 'POST' && path === '/issues/1/labels') throw httpError(403)
    },
  })
  const mutationSummary = []
  await assert.rejects(reconcile(mutation.api, undefined, line => mutationSummary.push(line)), { status: 403 })
  assert.ok(mutationSummary.includes('PR #1 review lookup: HTTP 503'))
  assert.ok(mutationSummary.includes('PR #1 add managed labels: HTTP 403'))
  assert.ok(mutationSummary.includes('Deferred backlog: complete.'))
  assert.ok(mutationSummary.includes('Result: aborted.'))
})

test('transport and server errors retry at most twice; rate limits never retry', async () => {
  for (const persistent of [false, true]) {
    let calls = 0
    const waits = []
    const api = githubApi({
      root: 'http://example.test', token: 'test',
      wait: async ms => waits.push(ms),
      fetcher: async () => {
        calls++
        if (calls === 1) throw new TypeError('transport error')
        if (calls === 2 || persistent) return new Response('', { status: 503 })
        return Response.json([])
      },
    })
    if (persistent) await assert.rejects(api.pages('/labels'), { status: 503 })
    else assert.deepEqual(await api.pages('/labels'), [])
    assert.equal(calls, 3)
    assert.deepEqual(waits, [250, 500])
  }
  for (const status of [403, 429, 503]) {
    let calls = 0
    const api = githubApi({
      root: 'http://example.test', token: 'test',
      wait: async () => assert.fail('must not retry a rate-limited request'),
      fetcher: async () => { calls++; return new Response('', { status, headers: { 'retry-after': '60' } }) },
    })
    await assert.rejects(api.pages('/labels'), { status, rateLimit: 'retry after 60s' })
    assert.equal(calls, 1)
  }
  const expired = githubApi({ root: 'http://example.test', token: 'test', deadline: 0, fetcher: async () => assert.fail('budget exhausted') })
  await assert.rejects(expired.pages('/labels'), { fatal: true })
})

test('mutations including retries are paced while reads are not delayed', async () => {
  const actions = []
  let posts = 0
  const api = githubApi({
    root: 'http://example.test', token: 'test',
    wait: async ms => actions.push(ms),
    fetcher: async (url, options) => {
      actions.push(options.method)
      if (options.method === 'POST' && ++posts === 1) return new Response('', { status: 503 })
      return Response.json([])
    },
  })
  await api.request('POST', '/labels', { name: 'deferred' })
  await api.pages('/labels')
  await api.request('DELETE', '/issues/1/labels/awaiting-contributor')
  await api.pages('/labels')
  assert.deepEqual(actions, ['POST', 250, 1000, 'POST', 'GET', 1000, 'DELETE', 'GET'])
})

test('API diagnostics are allowlisted, retain status and recognize headerless secondary limits', async () => {
  const api = githubApi({
    root: 'http://example.test', token: 'secret-token',
    fetcher: async () => Response.json({ message: 'Resource not accessible by integration', secret: 'secret-token' }, {
      status: 403,
      headers: { 'x-github-request-id': 'ABCD:1234:FFFF', 'x-accepted-github-permissions': 'issues=write; pull_requests=write' },
    }),
  })
  await assert.rejects(api.request('POST', '/issues/1/labels'), error => {
    assert.equal(error.status, 403)
    assert.equal(error.diagnostic, 'request ID ABCD:1234:FFFF; accepted permissions: issues=write; pull_requests=write; resource not accessible by integration')
    assert.ok(!JSON.stringify(error).includes('secret-token'))
    return true
  })
  const malicious = githubApi({
    root: 'http://example.test', token: 'secret-token',
    fetcher: async () => Response.json({ message: '::error::secret-token' }, {
      status: 403,
      headers: { 'x-github-request-id': 'secret-token', 'x-accepted-github-permissions': '<script>secret-token</script>' },
    }),
  })
  await assert.rejects(malicious.pages('/labels'), { status: 403, diagnostic: '' })
  let calls = 0
  const limited = githubApi({
    root: 'http://example.test', token: 'test',
    wait: async () => assert.fail('rate limit must not retry'),
    fetcher: async () => {
      calls++
      return Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 503 })
    },
  })
  await assert.rejects(limited.pages('/labels'), { status: 503, rateLimit: 'rate limit reported by API' })
  assert.equal(calls, 1)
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
  let denyWrites = true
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
        if (denyWrites) {
          req.resume()
          res.writeHead(403, { 'Content-Type': 'application/json', 'x-github-request-id': 'ABCD:1234:FFFF', 'x-accepted-github-permissions': 'pull_requests=write' })
          res.end(JSON.stringify({ message: 'Resource not accessible by integration', secret: 'test-token' }))
          return
        }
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
    const summary = join(dir, 'summary.md')
    await writeFile(event, JSON.stringify({ pull_request: { number: 1 } }))
    const run = () => promisify(execFile)(process.execPath, [fileURLToPath(new URL('./contributor-workflow.mjs', import.meta.url))], {
      timeout: 15000,
      env: { ...process.env, GH_TOKEN: 'test-token', GITHUB_EVENT_PATH: event, GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port, GITHUB_REPOSITORY: 'example/repo', GITHUB_STEP_SUMMARY: summary },
    })
    await assert.rejects(run(), error => {
      assert.match(error.stdout, /PR #1 add managed labels: HTTP 403/)
      assert.match(error.stdout, /accepted permissions: pull_requests=write/)
      assert.match(error.stdout, /request ID ABCD:1234:FFFF/)
      assert.match(error.stdout, /resource not accessible by integration/)
      assert.ok(!error.stdout.includes('test-token'))
      return true
    })
    assert.match(await readFile(summary, 'utf8'), /PR #1 add managed labels: HTTP 403/)
    assert.deepEqual(writes, [])
    assert.deepEqual(open.labels, tags('no-release', 'awaiting-contributor'))
    denyWrites = false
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

test('production CLI isolates failures across paginated PRs and preserves manual labels', async () => {
  const definitions = tags(...Object.keys(labels).map(n => n === 'deferred' ? 'Deferred' : n === 'awaiting-maintainer' ? 'Awaiting-Maintainer' : n))
  // Keep most of the paginated PRs already reconciled, so this test exercises
  // real production write pacing without waiting minutes on redundant writes.
  const pulls = Array.from({ length: 105 }, (_, i) => pr({
    number: i + 1,
    user: { id: i + 100, type: 'User', login: 'contributor-' + i },
    labels: tags('no-release', 'Awaiting-Maintainer'),
  }))
  const first = pulls[0], failing = pulls[1], last = pulls.at(-1)
  for (const p of [first, failing, last]) {
    p.user = pr().user
    p.labels = tags('no-release')
  }
  first.labels.push(...tags('Deferred', 'Deferred-Backlog', 'Awaiting-Contributor'))
  failing.labels.push(...tags('Deferred-Backlog', 'Awaiting-Contributor'))
  const closed = pr({ number: 106, state: 'closed', labels: tags('Deferred') })
  pulls.push(closed)
  const byNumber = new Map(pulls.map(p => [p.number, p]))
  const requests = [], writes = [], serverErrors = []
  let broken = true
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer test-token')
      const url = new URL(req.url, 'http://127.0.0.1')
      const path = url.pathname.replace('/repos/example/repo', '')
      requests.push([req.method, path, url.searchParams.get('page')])
      const send = (status, result) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(result))
      }
      const page = rows => {
        const start = (Number(url.searchParams.get('page')) - 1) * 100
        assert.equal(url.searchParams.get('per_page'), '100')
        return rows.slice(start, start + 100)
      }
      if (req.method === 'GET') {
        if (path === '/labels') return send(200, page(definitions))
        if (path === '/pulls') return send(200, page(pulls.filter(p => p.state === 'open')))
        if (path === '/issues') {
          const label = url.searchParams.get('labels')
          return send(200, page(pulls.filter(p => p.state === 'closed' && p.labels.some(l => l.name.toLowerCase() === label.toLowerCase())).map(p => ({ ...p, pull_request: {} }))))
        }
        const match = path.match(/^\/pulls\/(\d+)(\/reviews)?$/)
        if (match) {
          const n = Number(match[1])
          if (broken && (n === 106 || n === 2 && match[2])) return send(503, {})
          if (match[2]) {
            // Close a previously deferred PR between the initial read and writes.
            if (broken && n === 1) first.state = 'closed'
            return send(200, page([]))
          }
          return send(200, byNumber.get(n))
        }
      }
      const match = path.match(/^\/issues\/(\d+)\/labels(?:\/(.+))?$/)
      if (match) {
        const p = byNumber.get(Number(match[1]))
        if (req.method === 'POST' && !match[2]) {
          const chunks = []
          for await (const c of req) chunks.push(c)
          const body = JSON.parse(Buffer.concat(chunks).toString())
          for (const name of body.labels) {
            assert.ok(['Awaiting-Maintainer', 'awaiting-contributor', 'deferred-backlog'].includes(name))
            if (!p.labels.some(l => l.name.toLowerCase() === name.toLowerCase())) p.labels.push({ name })
          }
          writes.push([req.method, p.number, body.labels])
          return send(200, p.labels)
        }
        if (req.method === 'DELETE' && match[2]) {
          const name = decodeURIComponent(match[2])
          assert.ok(['awaiting-maintainer', 'awaiting-contributor', 'deferred-backlog'].includes(name.toLowerCase()))
          assert.ok(p.labels.some(l => l.name === name), 'must use actual attached spelling')
          p.labels = p.labels.filter(l => l.name !== name)
          writes.push([req.method, p.number, name])
          return send(200, p.labels)
        }
      }
      throw new Error('Unexpected request: ' + req.method + ' ' + path)
    } catch (error) {
      serverErrors.push(error)
      res.writeHead(500)
      res.end()
    }
  })
  const dir = await mkdtemp(join(tmpdir(), 'contributor-sweep-'))
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const event = join(dir, 'event.json'), summary = join(dir, 'summary.md')
    await writeFile(event, '{}')
    const run = async () => {
      await writeFile(summary, '')
      return promisify(execFile)(process.execPath, [fileURLToPath(new URL('./contributor-workflow.mjs', import.meta.url))], {
        timeout: 30000,
        env: { ...process.env, GH_TOKEN: 'test-token', GITHUB_EVENT_PATH: event, GITHUB_API_URL: 'http://127.0.0.1:' + server.address().port, GITHUB_REPOSITORY: 'example/repo', GITHUB_STEP_SUMMARY: summary },
      })
    }
    await assert.rejects(run(), /Reconciliation encountered 2 failure/)
    assert.ok(requests.some(([method, path, page]) => method === 'GET' && path === '/pulls' && page === '2'))
    assert.equal(requests.filter(([, path]) => path === '/pulls/2/reviews').length, 3)
    assert.equal(requests.filter(([, path]) => path === '/pulls/106').length, 3)
    assert.equal(first.state, 'closed')
    assert.ok(first.labels.some(l => l.name === 'Deferred'))
    assert.deepEqual(failing.labels, tags('no-release', 'Deferred-Backlog', 'Awaiting-Contributor'))
    assert.deepEqual(last.labels, tags('no-release', 'Awaiting-Maintainer'))
    const failedSummary = await readFile(summary, 'utf8')
    assert.match(failedSummary, /Deferred backlog: incomplete/)
    assert.match(failedSummary, /PR #106 deferred lookup: HTTP 503/)
    assert.match(failedSummary, /PR #2 review lookup: HTTP 503/)
    assert.match(failedSummary, /Result: failed with partial progress/)
    broken = false
    await run()
    assert.deepEqual(first.labels, tags('no-release', 'Deferred'))
    assert.deepEqual(failing.labels, tags('no-release', 'Deferred-Backlog', 'Awaiting-Maintainer'))
    assert.ok(last.labels.some(l => l.name === 'deferred-backlog'))
    const count = writes.length
    await run()
    assert.equal(writes.length, count)
    assert.match(await readFile(summary, 'utf8'), /Result: successful/)
    assert.deepEqual(serverErrors, [])
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})
