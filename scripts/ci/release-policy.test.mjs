import assert from 'node:assert/strict'
import test from 'node:test'
import {
  resolveCanaryRelease,
  resolveReleaseLabel,
  runCanaryReleasePolicy,
  validatePullRequestReleaseLabel,
} from './release-policy.mjs'

const sha = 'a'.repeat(40)
const mergedPr = (labels, overrides = {}) => ({
  number: 123,
  title: 'Test fix',
  body: 'Regression coverage',
  base: { ref: 'canary' },
  merged_at: '2026-12-07T00:00:00Z',
  merge_commit_sha: sha,
  labels: labels.map((name) => ({ name })),
  ...overrides,
})
const onPush = (...pullRequests) => resolveCanaryRelease({ eventName: 'push', sha, pullRequests })

for (const label of ['patch', 'minor', 'major', 'no-release']) {
  test(`accepts ${label} with unrelated labels`, () => {
    assert.equal(resolveReleaseLabel([label, 'bug']), label)
    assert.equal(resolveReleaseLabel([{ name: label }, { name: 'bug' }]), label)
  })
}

test('requires one release label, rejecting all conflicting pairs', () => {
  assert.throws(() => resolveReleaseLabel(['bug']), /exactly one/)
  assert.throws(() => resolveReleaseLabel([]), /exactly one/)
  const labels = ['patch', 'minor', 'major', 'no-release']
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      assert.throws(() => resolveReleaseLabel([labels[i], labels[j]]), /exactly one/)
      assert.throws(() => onPush(mergedPr([labels[i], labels[j]])), /exactly one/)
    }
  }
})

for (const bump of ['patch', 'minor', 'major']) {
  test(`publishes a ${bump} merge with its original PR metadata`, () => {
    assert.deepEqual(onPush(mergedPr([bump])), {
      publish: true, bump, prNumber: '123', prTitle: 'Test fix', prBody: 'Regression coverage',
    })
  })
}

test('no-release merge neither bumps nor publishes', () => {
  assert.deepEqual(onPush(mergedPr(['no-release'])), {
    publish: false, bump: 'none', prNumber: '123', prTitle: 'Test fix', prBody: 'Regression coverage',
  })
})

test('manual dispatch still publishes at the current version', () => {
  assert.deepEqual(resolveCanaryRelease({ eventName: 'workflow_dispatch', sha }), {
    publish: true, bump: 'none', prNumber: '', prTitle: '', prBody: '',
  })
})

test('selects the exact merged canary PR, not another associated PR', () => {
  const policy = onPush(
    mergedPr(['major'], { merged_at: null }),
    mergedPr(['major'], { base: { ref: 'feature/parent' } }),
    mergedPr(['major'], { merge_commit_sha: 'b'.repeat(40) }),
    mergedPr(['no-release']),
  )
  assert.equal(policy.publish, false)
})

test('rejects direct pushes, stale associations and ambiguous merged PRs', () => {
  assert.throws(() => onPush(), /exactly one merged canary PR/)
  assert.throws(() => onPush(mergedPr(['patch'], { merge_commit_sha: 'b'.repeat(40) })), /exactly one merged canary PR/)
  assert.throws(() => onPush(mergedPr(['patch']), mergedPr(['no-release'], { number: 124 })), /exactly one merged canary PR/)
  assert.throws(() => onPush(mergedPr([])), /exactly one release label/)
})

test('label-check adapter accepts no-release and fails conflicting labels', () => {
  const messages = []
  const core = { info: (message) => messages.push(message) }
  const validate = (labels) => validatePullRequestReleaseLabel({
    context: { payload: { pull_request: mergedPr(labels) } }, core,
  })
  validate(['no-release'])
  assert.match(messages[0], /no-release/)
  assert.throws(() => validate(['patch', 'no-release']), /exactly one/)
  assert.equal(messages.length, 1)
})

function workflowFixture(pullRequests, eventName = 'push') {
  const outputs = {}
  const calls = []
  const endpoint = () => {}
  return {
    outputs,
    calls,
    github: {
      rest: { repos: { listPullRequestsAssociatedWithCommit: endpoint } },
      async paginate(method, params) {
        assert.equal(method, endpoint)
        calls.push(params)
        return pullRequests
      },
    },
    context: { eventName, sha, repo: { owner: 'Listenarrs', repo: 'Listenarr' } },
    core: { setOutput: (key, value) => { outputs[key] = value }, info: () => {} },
  }
}

test('no-release workflow emits a false publication gate using exact push metadata', async () => {
  const fixture = workflowFixture([mergedPr(['no-release'])])
  await runCanaryReleasePolicy(fixture)
  assert.deepEqual(fixture.calls, [{
    owner: 'Listenarrs', repo: 'Listenarr', commit_sha: sha, per_page: 100,
  }])
  assert.deepEqual(fixture.outputs, {
    publish: 'false', bump: 'none', pr_number: '123', pr_title: 'Test fix', pr_body_raw: 'Regression coverage',
  })
})

test('patch workflow emits a true publication gate and preserves metadata', async () => {
  const fixture = workflowFixture([mergedPr(['patch'])])
  await runCanaryReleasePolicy(fixture)
  assert.deepEqual(fixture.outputs, {
    publish: 'true', bump: 'patch', pr_number: '123', pr_title: 'Test fix', pr_body_raw: 'Regression coverage',
  })
})

test('manual dispatch never queries PRs and emits an explicit rebuild decision', async () => {
  const fixture = workflowFixture([], 'workflow_dispatch')
  await runCanaryReleasePolicy(fixture)
  assert.deepEqual(fixture.calls, [])
  assert.deepEqual(fixture.outputs, {
    publish: 'true', bump: 'none', pr_number: '', pr_title: '', pr_body_raw: '',
  })
})

test('ambiguous PRs and API errors fail before emitting any publication outputs', async () => {
  const ambiguous = workflowFixture([mergedPr(['patch']), mergedPr(['no-release'], { number: 124 })])
  await assert.rejects(runCanaryReleasePolicy(ambiguous), /exactly one merged canary PR/)
  assert.deepEqual(ambiguous.outputs, {})
  const unavailable = workflowFixture([])
  unavailable.github.paginate = async () => { throw new Error('GitHub API unavailable') }
  await assert.rejects(runCanaryReleasePolicy(unavailable), /GitHub API unavailable/)
  assert.deepEqual(unavailable.outputs, {})
})
