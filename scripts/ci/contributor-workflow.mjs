import { readFile, appendFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const labels = {
  'deferred': ['D4C5F9', 'Closed or postponed work that remains outstanding'],
  'awaiting-contributor': ['FBCA04', 'Contributor action is required'],
  'awaiting-maintainer': ['1D76DB', 'Ready for maintainer review or decision'],
  'ready-for-development': ['0E8A16', 'Issue approved for implementation'],
  'maintainer-approved': ['006B75', 'Maintainer-approved exception to deferred backlog priority'],
  'superseded': ['CFD3D7', 'Work replaced by another implementation'],
  'deferred-backlog': ['D4C5F9', 'Contributor has other deferred work; informational only'],
}

const managed = ['awaiting-contributor', 'awaiting-maintainer', 'deferred-backlog']
const names = item => new Set(item.labels.map(label => label.name))
const human = item => item.user?.type === 'User' && !item.user.login.endsWith('[bot]')
const eligible = pr => human(pr) && ['canary', 'beta'].includes(pr.base.ref)

// A review on an older commit is not a demand to repeat changes already pushed.
// Comments do not override a decisive review; dismissal does.
export function desiredLabels(pr, reviews, deferred) {
  if (pr.state !== 'open' || !eligible(pr)) return []
  const latest = new Map()
  for (const review of reviews) {
    if (!review.user || review.user.id === pr.user.id || review.user.type !== 'User') continue
    if (!['OWNER', 'MEMBER', 'COLLABORATOR'].includes(review.author_association)) continue
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue
    // Pending reviews can be created long before submission, so IDs alone
    // do not establish the order of decisions. Only submitted reviews count.
    const submittedAt = Date.parse(review.submitted_at)
    if (!Number.isFinite(submittedAt)) throw new Error('Decisive review is missing a valid submission timestamp')
    const previous = latest.get(review.user.id)
    if (!previous || submittedAt > previous.submittedAt ||
        (submittedAt === previous.submittedAt && review.id > previous.review.id)) {
      latest.set(review.user.id, { review, submittedAt })
    }
  }
  const blocked = [...latest.values()].some(({ review }) => review.state === 'CHANGES_REQUESTED' && review.commit_id === pr.head.sha)
  const desired = [pr.draft || blocked ? 'awaiting-contributor' : 'awaiting-maintainer']
  if (!names(pr).has('maintainer-approved') && deferred.some(item => item.user?.id === pr.user.id && item.number !== pr.number)) {
    desired.push('deferred-backlog')
  }
  return desired
}

export function labelChanges(pr, desired) {
  const current = names(pr)
  // An explicitly deferred PR stops being parked when reopened; never remove
  // a maintainer's classification from a closed, unmerged PR.
  const remove = managed.filter(label => current.has(label) && !desired.includes(label))
  if (pr.state === 'open' && current.has('deferred') && eligible(pr)) remove.push('deferred')
  return { add: desired.filter(label => !current.has(label)), remove }
}

export async function reconcile(api, number, report = () => {}) {
  const existing = new Set((await api.pages('/labels')).map(label => label.name))
  for (const [name, [color, description]] of Object.entries(labels)) {
    if (!existing.has(name)) {
      try { await api.request('POST', '/labels', { name, color, description }) }
      catch (error) {
        // A human may have created the label after the initial list.
        if (error.status !== 422 || !(await api.pages('/labels')).some(label => label.name === name)) throw error
      }
    }
  }
  const deferred = (await api.pages('/issues?state=closed&labels=deferred')).filter(item =>
    item.pull_request && !item.pull_request.merged_at && !names(item).has('superseded') && human(item))
  const parked = []
  for (const item of deferred) {
    // Confirm merge status from the authoritative PR endpoint, not an issue projection.
    const pr = await api.request('GET', `/pulls/${item.number}`)
    if (pr.state === 'closed' && !pr.merged_at && eligible(pr) && names(pr).has('deferred') && !names(pr).has('superseded')) parked.push(pr)
  }
  const targets = new Set(number ? [number] : (await api.pages('/pulls?state=open')).map(pr => pr.number))
  if (!number) {
    // Repair missed closure events too, without scanning all historical PRs.
    for (const label of managed) {
      for (const item of await api.pages(`/issues?state=closed&labels=${label}`)) {
        if (item.pull_request) targets.add(item.number)
      }
    }
  }
  for (const n of targets) {
    const pr = await api.request('GET', `/pulls/${n}`)
    const reviews = eligible(pr) && pr.state === 'open' && !pr.draft ? await api.pages(`/pulls/${n}/reviews`) : []
    const desired = desiredLabels(pr, reviews, parked)
    const changes = labelChanges(pr, desired)
    // Only mutate managed labels; never replace the entire label set.
    if (changes.add.length) await api.request('POST', `/issues/${n}/labels`, { labels: changes.add })
    for (const label of changes.remove) {
      try { await api.request('DELETE', `/issues/${n}/labels/${encodeURIComponent(label)}`) }
      catch (error) { if (error.status !== 404) throw error }
    }
    if (desired.includes('deferred-backlog')) report(`PR #${n}: deferred work ${parked.filter(item => item.user.id === pr.user.id).map(item => `#${item.number}`).join(', ')} (informational)`)
  }
}

export function githubApi({ root, token, fetcher = fetch }) {
  async function request(method, path, body) {
    const response = await fetcher(`${root}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
    })
    if (!response.ok) throw Object.assign(new Error(`GitHub API ${method} failed: ${response.status}`), { status: response.status })
    return response.status === 204 ? undefined : response.json()
  }
  async function pages(path) {
    const results = []
    for (let page = 1; ; page++) {
      const batch = await request('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`)
      if (!Array.isArray(batch)) throw new Error('Expected a paginated array')
      results.push(...batch)
      if (batch.length < 100) return results
    }
  }
  return { request, pages }
}

async function main() {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const api = githubApi({ root: `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}`, token: process.env.GH_TOKEN })
  const summary = []
  // A deferred-label change on a closed PR is reflected across that author's
  // other open work on the next full sweep. Do not infer deferral from closure.
  await reconcile(api, event.pull_request?.number, line => summary.push(line))
  if (summary.length && process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n\n')}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
