import { readFile, appendFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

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
const reviewLabels = managed.slice(0, 2)
const normalizeLabel = name => name.toLowerCase()
const labelMap = list => new Map(list.map(label => [normalizeLabel(label.name), label.name]))
const names = item => labelMap(item.labels)
const human = item => item.user?.type === 'User' && !item.user.login.endsWith('[bot]')
const eligible = pr => human(pr) && ['canary', 'beta'].includes(pr.base.ref)

// A review on an older commit is not a demand to repeat changes already pushed.
// Comments do not override a decisive review; dismissal does.
function desiredReviewLabel(pr, reviews) {
  if (pr.draft) return 'awaiting-contributor'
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
  return blocked ? 'awaiting-contributor' : 'awaiting-maintainer'
}

function desiredBacklog(pr, deferred) {
  return !names(pr).has('maintainer-approved') && deferred.some(item => item.user?.id === pr.user.id && item.number !== pr.number)
}

export function desiredLabels(pr, reviews, deferred) {
  if (pr.state !== 'open' || !eligible(pr)) return []
  return combineLabels(pr, reviews === undefined && !pr.draft ? undefined : desiredReviewLabel(pr, reviews), deferred)
}

function combineLabels(pr, reviewLabel, deferred) {
  const current = names(pr)
  // Unknown input is not an empty list. Preserve the affected derived state.
  const desired = reviewLabel === undefined ? reviewLabels.filter(label => current.has(label)) : [reviewLabel]
  if (deferred === undefined ? current.has('deferred-backlog') : desiredBacklog(pr, deferred)) desired.push('deferred-backlog')
  return desired
}

export function labelChanges(pr, desired, definitions = new Map()) {
  const current = names(pr)
  const wanted = new Set(desired.map(normalizeLabel))
  // Only automation-owned labels can be changed. In particular, reopening
  // never deletes a maintainer's deferred classification.
  return {
    add: managed.filter(label => wanted.has(label) && !current.has(label)).map(label => definitions.get(label) ?? label),
    remove: managed.filter(label => current.has(label) && !wanted.has(label)).map(label => current.get(label)),
  }
}

const globalFailure = error => error.fatal || error.rateLimit || [401, 403, 429].includes(error.status)
const failureDetail = error => error.status ? `HTTP ${error.status}${error.rateLimit ? ` (${error.rateLimit})` : ''}${error.diagnostic ? ` [${error.diagnostic}]` : ''}`
  : error.fatal ? 'reconciliation time budget exhausted' : 'request or data validation failed'

export async function reconcile(api, number, report = () => {}) {
  const failures = []
  let backlogComplete = false
  let inspected = 0, updated = 0, unchanged = 0
  let aborted = false
  let phase = 'List repository labels'
  const record = (context, error) => {
    failures.push(`${context}: ${failureDetail(error)}`)
    if (globalFailure(error)) throw error
  }
  const attempt = async (context, action) => {
    try { return await action() }
    catch (error) { record(context, error); return undefined }
  }
  try {
    let existing = labelMap(await api.pages('/labels'))
    for (const [name, [color, description]] of Object.entries(labels)) {
      if (!existing.has(name)) {
        phase = `Ensure repository label ${name}`
        try {
          await api.request('POST', '/labels', { name, color, description })
          existing.set(name, name)
        } catch (error) {
          // Concurrent label creation is harmless, including different casing.
          if (globalFailure(error) || error.status !== 422) throw error
          existing = labelMap(await api.pages('/labels'))
          if (!existing.has(name)) throw error
        }
      }
    }
    const issuePath = label => `/issues?state=closed&labels=${encodeURIComponent(existing.get(label) ?? label)}`
    const parked = []
    phase = 'Discover deferred backlog'
    const deferred = await attempt('List deferred PRs', () => api.pages(issuePath('deferred')))
    let discoveredAllDeferred = deferred !== undefined
    for (const item of deferred ?? []) {
      if (!item.pull_request) continue
      // Confirm current classification on the authoritative PR endpoint.
      const pr = await attempt(`PR #${item.number} deferred lookup`, async () => {
        const candidate = await api.request('GET', `/pulls/${item.number}`)
        return candidate.state === 'closed' && !candidate.merged_at && eligible(candidate) &&
          names(candidate).has('deferred') && !names(candidate).has('superseded') ? candidate : null
      })
      if (pr === undefined) discoveredAllDeferred = false
      else if (pr) parked.push(pr)
    }
    backlogComplete = discoveredAllDeferred
    phase = 'List open PRs'
    const targets = new Set(number ? [number] : (await api.pages('/pulls?state=open')).map(pr => pr.number))
    if (!number) {
      // Repair missed closure events too, without scanning all historical PRs.
      for (const label of managed) {
        phase = `Discover closed PRs with ${label}`
        const items = await attempt(`List closed PRs with ${label}`, () => api.pages(issuePath(label)))
        for (const item of items ?? []) if (item.pull_request) targets.add(item.number)
      }
    }
    for (const n of targets) {
      inspected++
      phase = `PR #${n} reconciliation`
      const failureCount = failures.length
      let changed = false
      let operation = 'read PR'
      try {
        const pr = await api.request('GET', `/pulls/${n}`)
        let desired = []
        if (eligible(pr) && pr.state === 'open') {
          operation = 'review lookup'
          const reviewLabel = await attempt(`PR #${n} review lookup`, async () =>
            desiredReviewLabel(pr, pr.draft ? [] : await api.pages(`/pulls/${n}/reviews`)))
          operation = 'calculate managed labels'
          desired = combineLabels(pr, reviewLabel, backlogComplete ? parked : undefined)
        }
        const changes = labelChanges(pr, desired, existing)
        // Only mutate managed labels; never replace the entire label set.
        if (changes.add.length) {
          operation = 'add managed labels'
          await api.request('POST', `/issues/${n}/labels`, { labels: changes.add })
          changed = true
        }
        for (const label of changes.remove) {
          operation = 'remove managed label'
          try { await api.request('DELETE', `/issues/${n}/labels/${encodeURIComponent(label)}`); changed = true }
          catch (error) { if (globalFailure(error) || error.status !== 404) throw error }
        }
        if (backlogComplete && desired.includes('deferred-backlog')) report(`PR #${n}: deferred work ${parked.filter(item => item.user.id === pr.user.id).map(item => `#${item.number}`).join(', ')} (informational)`)
      } catch (error) {
        // Do not double-record a fatal review lookup already recorded above.
        if (globalFailure(error) && operation === 'review lookup') throw error
        record(`PR #${n} ${operation}`, error)
      } finally {
        if (changed) updated++
        else if (failures.length === failureCount) unchanged++
      }
    }
  } catch (error) {
    aborted = true
    report(`Reconciliation aborted during ${phase}: ${failureDetail(error)}`)
    throw error
  } finally {
    report(`PRs inspected: ${inspected}; updated: ${updated}; unchanged without errors: ${unchanged}.`)
    report(`Deferred backlog: ${backlogComplete ? 'complete' : 'incomplete'}.`)
    for (const failure of failures) report(failure)
    report(`Result: ${aborted ? 'aborted' : failures.length ? 'failed with partial progress' : 'successful'}.`)
  }
  if (failures.length) throw new Error(`Reconciliation encountered ${failures.length} failure(s)`)
}

// Only emit known API messages and tightly constrained diagnostic headers.
// Never log the raw response, arbitrary body fields, request body or token.
async function apiDiagnostic(response) {
  const fields = []
  const requestId = response.headers?.get('x-github-request-id')
  if (requestId && /^[A-Fa-f0-9:]{1,100}$/.test(requestId)) fields.push(`request ID ${requestId}`)
  const permissions = response.headers?.get('x-accepted-github-permissions')
  if (permissions && permissions.length <= 500 &&
      /^[a-z_]+=(?:read|write|admin)(?:[,;] *[a-z_]+=(?:read|write|admin))*$/.test(permissions)) {
    fields.push(`accepted permissions: ${permissions}`)
  }
  try {
    const { message } = await response.json()
    if (typeof message === 'string') {
      if (message === 'Resource not accessible by integration') fields.push('resource not accessible by integration')
      else if (message === 'Resource not accessible by personal access token') fields.push('resource not accessible by token')
      else if (message === 'Bad credentials') fields.push('bad credentials')
      else if (/secondary rate limit/i.test(message)) fields.push('secondary rate limit')
      else if (/API rate limit exceeded/i.test(message)) fields.push('primary rate limit')
    }
  } catch {
    // A non-JSON or interrupted error body must not mask its HTTP status.
  }
  return fields.join('; ')
}

export function githubApi({ root, token, fetcher = fetch, wait = delay, deadline = Date.now() + 8 * 60_000 }) {
  let mutated = false
  async function request(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      // Reconciliation is sequential. Pace every mutation attempt (including
      // retries and label creation), without delaying reads.
      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
        if (mutated) {
          if (Date.now() + 1000 >= deadline) throw Object.assign(new Error('Reconciliation time budget exhausted'), { fatal: true })
          await wait(1000)
        }
        mutated = true
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw Object.assign(new Error('Reconciliation time budget exhausted'), { fatal: true })
      let error
      try {
        const response = await fetcher(`${root}${path}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(Math.min(10_000, remaining)),
        })
        if (response.ok) return response.status === 204 ? undefined : await response.json()
        const retryAfter = response.headers?.get('retry-after')
        const reset = response.headers?.get('x-ratelimit-reset')
        const exhausted = response.headers?.get('x-ratelimit-remaining') === '0'
        const rateLimit = retryAfter && /^\d+$/.test(retryAfter) ? `retry after ${retryAfter}s`
          : exhausted && reset && /^\d+$/.test(reset) ? `rate limit reset epoch ${reset}` : undefined
        // Retain HTTP status even if diagnostic extraction fails.
        error = Object.assign(new Error(`GitHub API ${method} failed: ${response.status}`), { status: response.status, rateLimit })
        const diagnostic = await apiDiagnostic(response)
        error.diagnostic = diagnostic
        if (!rateLimit && /(?:primary|secondary) rate limit/.test(diagnostic)) error.rateLimit = 'rate limit reported by API'
      } catch (cause) {
        error ??= Object.assign(new Error(`GitHub API ${method} transport or response failure`), { cause })
      }
      // Label adds/deletes are set operations; creating a label is protected
      // by duplicate detection above. Retry only transient failures, never
      // auth/rate-limit responses. A later sweep handles those safely.
      const transient = !error.rateLimit && (!error.status || error.status >= 500)
      if (!transient || attempt >= 2) throw error
      const pause = 250 * 2 ** attempt
      if (Date.now() + pause >= deadline) throw Object.assign(new Error('Reconciliation time budget exhausted'), { fatal: true })
      await wait(pause)
    }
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
  const summary = []
  try {
    const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
    const api = githubApi({ root: `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}`, token: process.env.GH_TOKEN })
    // Deferred-label changes on closed PRs propagate on the next full sweep.
    await reconcile(api, event.pull_request?.number, line => summary.push(line))
  } finally {
    if (!summary.length) summary.push('Result: aborted before reconciliation.')
    // Print the same bounded, sanitized operation details in the job log.
    for (const line of summary) console.log(`Contributor workflow: ${line}`)
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n\n')}\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
