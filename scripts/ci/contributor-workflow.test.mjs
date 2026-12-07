import test from 'node:test'
import assert from 'node:assert/strict'
import { desiredLabels, labelChanges, reconcile, githubApi, labels } from './contributor-workflow.mjs'

const pr = (overrides = {}) => ({ number: 1, state: 'open', draft: false, user: { id: 10, type: 'User', login: 'contributor' }, base: { ref: 'canary' }, head: { sha: 'head' }, labels: [], ...overrides })
const review = (state, overrides = {}) => ({ id: 1, user: { id: 20, type: 'User' }, author_association: 'MEMBER', commit_id: 'head', state, ...overrides })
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
