const releaseLabels = ['patch', 'minor', 'major', 'no-release']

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
