const releaseLabels = ['patch', 'minor', 'major', 'no-release']

function parseVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Expected a three-part application version, got ${version || '(none)'}`)
  }
  return version.split('.').map(BigInt)
}

export function resolveVersionTarget(sourceVersion, bump) {
  const [major, minor, patch] = parseVersion(sourceVersion)
  switch (bump) {
    case 'major': return `${major + 1n}.0.0`
    case 'minor': return `${major}.${minor + 1n}.0`
    case 'patch': return `${major}.${minor}.${patch + 1n}`
    case 'none': return sourceVersion
    default: throw new Error(`Invalid version bump: ${bump}`)
  }
}

export function classifyVersionTarget(branchVersion, targetVersion) {
  const branch = parseVersion(branchVersion)
  const target = parseVersion(targetVersion)
  for (let i = 0; i < branch.length; i++) {
    if (branch[i] > target[i]) return 'superseded'
    if (branch[i] < target[i]) return 'pending'
  }
  return 'applied'
}

export function resolveReleaseLabel(labels) {
  const names = labels.map((label) => (typeof label === 'string' ? label : label.name))
  const found = releaseLabels.filter((label) => names.includes(label))
  if (found.length !== 1) {
    throw new Error(
      `Expected exactly one release label (${releaseLabels.join(', ')}); found ${found.join(', ') || '(none)'}.`,
    )
  }
  return found[0]
}

export function resolveCanaryRelease({ eventName, sha, pullRequests = [] }) {
  if (eventName === 'workflow_dispatch') {
    return { publish: true, bump: 'none', prNumber: '', prTitle: '', prBody: '' }
  }
  if (eventName !== 'push') throw new Error(`Unsupported canary event: ${eventName}`)

  // The push head must be the result of a merged PR into canary. An open PR,
  // a stacked PR's earlier merge, or another branch's PR must not decide policy.
  const matches = pullRequests.filter(
    (pr) => pr.base?.ref === 'canary' && pr.merged_at && pr.merge_commit_sha === sha,
  )
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly one merged canary PR for ${sha}; found ${matches.length}. Use workflow_dispatch for an intentional rebuild.`,
    )
  }

  const pr = matches[0]
  const label = resolveReleaseLabel(pr.labels || [])
  return {
    publish: label !== 'no-release',
    bump: label === 'no-release' ? 'none' : label,
    prNumber: String(pr.number),
    prTitle: pr.title || '',
    prBody: pr.body || '',
  }
}

export function validatePullRequestReleaseLabel({ context, core }) {
  const pr = context.payload.pull_request
  const label = resolveReleaseLabel(pr.labels)
  core.info(`Release label '${label}' found on PR #${pr.number}.`)
}

export const trustedLabelStatus = 'release-policy/label'

export async function reportTrustedReleaseLabel({ github, context, core, prNumber }) {
  if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw new Error('Invalid PR number')
  // Read current metadata after entering the shared validation queue. Never use stale
  // label snapshots or execute any code from the PR head in this workflow.
  const report = (sha, state, description) => github.rest.repos.createCommitStatus({
    ...context.repo,
    sha,
    context: trustedLabelStatus,
    state,
    description,
  })
  const eventSha = context.payload?.pull_request?.head?.sha
  if (/^[a-f0-9]{40}$/.test(eventSha || '')) {
    await report(eventSha, 'pending', 'Validating current release labels')
  }
  const openPrs = await github.paginate(github.rest.pulls.list, {
    ...context.repo, state: 'open', base: 'canary', per_page: 100,
  })
  const canaryPrs = openPrs.filter((item) => item.state === 'open' && item.base?.ref === 'canary')
  const pr = canaryPrs.find((item) => item.number === prNumber)
  if (pr && !/^[a-f0-9]{40}$/.test(pr.head?.sha || '')) throw new Error('Invalid PR head SHA')
  const heads = new Set([pr?.head?.sha, eventSha].filter((head) =>
    /^[a-f0-9]{40}$/.test(head || '') && canaryPrs.some((item) => item.head?.sha === head)))
  let result
  const failures = []
  for (const head of heads) {
    if (head !== eventSha) await report(head, 'pending', 'Validating current release labels')
    // Commit statuses are SHA-scoped, not PR-scoped. Validate every sibling
    // at this SHA, including those left behind by a closed or updated PR.
    const siblings = canaryPrs.filter((item) => item.head?.sha === head)
    let labels
    try {
      labels = siblings.map((item) => resolveReleaseLabel(item.labels || []))
    } catch (error) {
      await report(head, 'failure', 'Every open canary PR at this SHA needs exactly one release label')
      failures.push(error)
      continue
    }
    await report(head, 'success', 'All open canary PRs at this SHA have valid release labels')
    const index = siblings.findIndex((item) => item.number === prNumber)
    if (index !== -1) result = { sha: head, label: labels[index] }
  }
  if (failures.length) throw failures[0]
  if (result) core.info(`Trusted release label '${result.label}' found on PR #${prNumber}.`)
  else core.info(`PR #${prNumber} is no longer an open canary PR.`)
  return result
}

export async function runCanaryReleasePolicy({ github, context, core }) {
  const pullRequests = context.eventName === 'push'
    ? await github.paginate(github.rest.repos.listPullRequestsAssociatedWithCommit, {
        ...context.repo,
        commit_sha: context.sha,
        per_page: 100,
      })
    : []
  const policy = resolveCanaryRelease({ eventName: context.eventName, sha: context.sha, pullRequests })
  core.setOutput('publish', String(policy.publish))
  core.setOutput('bump', policy.bump)
  core.setOutput('pr_number', policy.prNumber)
  core.setOutput('pr_title', policy.prTitle)
  core.setOutput('pr_body_raw', policy.prBody)
  core.info(policy.publish
    ? `Canary publication eligible (bump: ${policy.bump}).`
    : `PR #${policy.prNumber} has no-release; tests still run independently. No version bump or publication.`)
}
