import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  resolveCanaryRelease,
  resolveReleaseLabel,
  runCanaryReleasePolicy,
  validatePullRequestReleaseLabel,
  resolveVersionTarget,
  classifyVersionTarget,
  reportTrustedReleaseLabel,
  trustedLabelStatus,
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

test('release targets are deterministic and never decrement a newer canary version', () => {
  const patch = resolveVersionTarget('1.11.3', 'patch')
  const minor = resolveVersionTarget('1.11.3', 'minor')
  const major = resolveVersionTarget('1.11.3', 'major')
  assert.deepEqual([patch, minor, major], ['1.11.4', '1.12.0', '2.0.0'])
  // An older policy job may reach the queue last. Its higher target still
  // executes, whereas a lower target is covered by the newer version.
  assert.equal(classifyVersionTarget(patch, major), 'pending')
  assert.equal(classifyVersionTarget(major, patch), 'superseded')
  assert.equal(classifyVersionTarget(major, minor), 'superseded')
  assert.equal(classifyVersionTarget(minor, major), 'pending')
  assert.equal(classifyVersionTarget(major, major), 'applied')
  assert.equal(resolveVersionTarget('1.11.3', 'none'), '1.11.3')
})

test('invalid or unknown version inputs fail closed', () => {
  for (const version of ['', '1.2', '1.2.3-beta', '1.02.3', '1.2.3.4']) {
    assert.throws(() => resolveVersionTarget(version, 'patch'), /three-part/)
    assert.throws(() => classifyVersionTarget(version, '1.2.3'), /three-part/)
  }
  assert.throws(() => resolveVersionTarget('1.2.3', 'no-release'), /Invalid version bump/)
})

const livePr = (labels, overrides = {}) => mergedPr(labels, {
  state: 'open', merged_at: null, head: { sha }, ...overrides,
})

function trustedFixture(pullRequests, eventHead = sha) {
  const statuses = []
  const calls = []
  const endpoint = () => {}
  return {
    statuses, calls, prNumber: 123,
    github: {
      rest: {
        pulls: { list: endpoint },
        repos: { async createCommitStatus(status) { statuses.push(status) } },
      },
      async paginate(method, params) {
        assert.equal(method, endpoint)
        calls.push(params)
        return pullRequests
      },
    },
    context: {
      repo: { owner: 'Listenarrs', repo: 'Listenarr' },
      // Deliberately stale event labels: the live PR query is authoritative.
      payload: { pull_request: { head: { sha: eventHead }, labels: [{ name: 'patch' }] } },
    },
    core: { info: () => {} },
  }
}

test('trusted enforcement uses current labels and reports on the current head, not the base SHA', async () => {
  const currentHead = 'b'.repeat(40)
  const fixture = trustedFixture([livePr(['no-release'], { head: { sha: currentHead } })])
  assert.deepEqual(await reportTrustedReleaseLabel(fixture), { sha: currentHead, label: 'no-release' })
  assert.deepEqual(fixture.calls, [{ owner: 'Listenarrs', repo: 'Listenarr', state: 'open', base: 'canary', per_page: 100 }])
  assert.deepEqual(fixture.statuses.map(({ sha, state, context }) => ({ sha, state, context })), [
    { sha, state: 'pending', context: trustedLabelStatus },
    { sha: currentHead, state: 'pending', context: trustedLabelStatus },
    { sha: currentHead, state: 'success', context: trustedLabelStatus },
  ])
})

test('trusted validation fails conflicting or missing labels even if the event was valid', async () => {
  for (const labels of [[], ['patch', 'no-release']]) {
    const fixture = trustedFixture([livePr(labels)])
    await assert.rejects(reportTrustedReleaseLabel(fixture), /exactly one/)
    assert.deepEqual(fixture.statuses.map(({ state }) => state), ['pending', 'failure'])
  }
})

test('shared head SHA cannot inherit a valid status from a different valid PR', async () => {
  const fixture = trustedFixture([livePr(['patch']), livePr([], { number: 124 })])
  await assert.rejects(reportTrustedReleaseLabel(fixture), /exactly one/)
  assert.deepEqual(fixture.statuses.map(({ state }) => state), ['pending', 'failure'])
})

test('automated version bump validation works without a pull_request_target event', async () => {
  const fixture = trustedFixture([livePr(['automated', 'version-bump', 'no-release'])])
  fixture.context.payload = {}
  assert.deepEqual(await reportTrustedReleaseLabel(fixture), { sha, label: 'no-release' })
  assert.deepEqual(fixture.statuses.map(({ state }) => state), ['pending', 'success'])
})

test('API errors leave the known event head pending and never report success', async () => {
  const fixture = trustedFixture([])
  fixture.github.paginate = async () => { throw new Error('API unavailable') }
  await assert.rejects(reportTrustedReleaseLabel(fixture), /API unavailable/)
  assert.deepEqual(fixture.statuses.map(({ state }) => state), ['pending'])
})

test('retargeted or closed PRs do not receive a successful canary status', async () => {
  const fixture = trustedFixture([livePr(['patch'], { base: { ref: 'beta' } })])
  assert.equal(await reportTrustedReleaseLabel(fixture), undefined)
  assert.deepEqual(fixture.statuses.map(({ state }) => state), ['pending'])
})

test('closing a conflicting sibling revalidates the remaining PR at that SHA', async () => {
  const fixture = trustedFixture([livePr(['no-release'], { number: 124 })])
  assert.equal(await reportTrustedReleaseLabel(fixture), undefined)
  assert.deepEqual(fixture.statuses.map(({ state }) => state), ['pending', 'success'])
})

test('updating a PR also revalidates the siblings at its former head', async () => {
  const currentHead = 'b'.repeat(40)
  const fixture = trustedFixture([
    livePr(['no-release'], { head: { sha: currentHead } }),
    livePr(['patch'], { number: 124 }),
  ])
  assert.deepEqual(await reportTrustedReleaseLabel(fixture), { sha: currentHead, label: 'no-release' })
  assert.deepEqual(fixture.statuses.map(({ sha, state }) => ({ sha, state })), [
    { sha, state: 'pending' },
    { sha: currentHead, state: 'pending' },
    { sha: currentHead, state: 'success' },
    { sha, state: 'success' },
  ])
})

test('publication queue and trusted status are wired separately from PR preview and ordinary CI', () => {
  const workflow = (name) => readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8')
  const canary = workflow('canary')
  const publisher = workflow('canary-publish')
  const trusted = workflow('trusted-release-label')
  const preview = workflow('validate-pr-labels')
  assert.doesNotMatch(canary, /^concurrency:/m)
  assert.match(canary, /if: needs\.release-policy\.outputs\.publish == 'true'/)
  assert.match(publisher, /queue: max\s+cancel-in-progress: false/)
  assert.match(publisher, /checkout_ref: \$\{\{ needs\.canary-build\.outputs\.publish_sha \}\}/)
  assert.match(publisher, /if: needs\.canary-build\.outputs\.publish == 'true'/)
  assert.match(trusted, /pull_request_target:/)
  assert.match(trusted, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.sha \}\}/)
  assert.match(trusted, /statuses: write/)
  assert.doesNotMatch(trusted, /pull_request\.head\.sha|allow-unsafe-pr-checkout|secrets\.GH_PAT/)
  assert.doesNotMatch(preview, /statuses: write|pull_request_target:/)
  assert.match(workflow('run-tests'), /node --test scripts\/ci\/release-policy\.test\.mjs/)
})
