import type { ApiReply } from './api-stubs.js'
import type { Scan } from './job-event-server-model.js'

// What the real job event service refuses or answers by the rules of its handler and dispatcher
// (UnmatchedScanJobEventHandler, JobEventDispatcher, JobEventReplayBuffer), so a test never passes on a
// looser server than the backend

// The reason a page may report with a fail
export const FAIL_REASON_OF_PAGE = 'start-unanswered'
// What the replay buffer takes in one query
const MAX_REPLAY_RANGES = 20

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const invalidPayload = (...fieldErrors: Array<{ field: string; message: string }>): ApiReply => ({
  statusCode: 400,
  body: {
    code: 'invalid_payload',
    message: 'The payload does not match the command or query.',
    fieldErrors,
  },
})

type CommandBody = {
  browserId?: unknown
  sessionId?: unknown
  command?: unknown
  resend?: unknown
  payload?: { jobExternalId?: unknown; reason?: unknown }
}

/** The refusal of a command whose envelope or payload the service would not hand to the handler, or null. */
export function commandRefusal(body: CommandBody): ApiReply | null {
  const notUuids = (['browserId', 'sessionId'] as const)
    .filter((field) => typeof body[field] !== 'string' || !UUID.test(body[field]))
    .map((field) => ({ field, message: 'Must be a UUID.' }))
  if (notUuids.length > 0) return invalidPayload(...notUuids)
  // The flag is true or false: the server reads no null for it
  if (body.resend === null)
    return invalidPayload({ field: 'resend', message: 'Must be true or false.' })
  const id = body.payload?.jobExternalId
  if (typeof id !== 'string' || id === '')
    return invalidPayload({ field: 'jobExternalId', message: 'A job external id cannot be empty.' })
  if (body.command === 'fail' && body.payload?.reason !== FAIL_REASON_OF_PAGE)
    return invalidPayload({ field: 'reason', message: 'A fail needs a known reason.' })
  return null
}

/** `409 job_ended`: how the scan the id led to ended (the scan a joining start joined, else the id sent). */
export function jobEndedReply(
  sent: string,
  ended: { id?: string; status: string; replacedBy?: string | null; errorReason?: string | null },
): ApiReply {
  return {
    statusCode: 409,
    body: {
      code: 'job_ended',
      message: 'This scan already ended',
      details: {
        jobExternalId: sent,
        scanJobExternalId: ended.id ?? sent,
        status: ended.status,
        replacedBy: ended.replacedBy ?? null,
        errorReason: ended.errorReason ?? null,
      },
    },
  }
}

/**
 * The id a status or results answer carries: the id the page asked under, plus the scan's own when the
 * asked id is one a joining start led to (the answer is of that id, and names the scan).
 */
export const askedIdsOf = (asked: string, scanId: string) => ({
  jobExternalId: asked,
  ...(asked !== scanId ? { scanJobExternalId: scanId } : {}),
})

/** `409 job_id_conflict`, the browser's id already led to something it may not take over. */
export const jobIdConflictReply = (message: string): ApiReply => ({
  statusCode: 409,
  body: { code: 'job_id_conflict', message },
})

/** The scan as a start of an id sent again, or the first time, finds it ended: refused as the backend does. */
export function endedScanReply(scan: Scan, sent: string, resend: boolean): ApiReply {
  const dropped = scan.status === 'Replaced' || scan.status === 'Expired'
  if (!dropped && !resend)
    return jobIdConflictReply(
      'This job external id already led to a scan that ended: a new start needs a new id.',
    )
  return jobEndedReply(sent, {
    id: scan.id !== sent ? scan.id : undefined,
    status: scan.status,
    replacedBy: scan.replacedBy,
    errorReason: scan.status === 'Failed' ? scan.errorReason : null,
  })
}

const REPLAY_STATUS: Record<string, number> = {
  replay_limit_exceeded: 422,
  events_unavailable: 410,
  boot_mismatch: 410,
}

/** The status the service answers a refused replay with. */
export const replayStatusOf = (code: string) => REPLAY_STATUS[code] ?? 400

type EventId = { boot: number; count: number }
const eventIdOf = (text: unknown): EventId | null => {
  const match = typeof text === 'string' ? /^(\d+)-(\d+)$/.exec(text) : null
  return match ? { boot: Number(match[1]), count: Number(match[2]) } : null
}
const isAfter = (left: EventId, right: EventId) =>
  left.boot !== right.boot ? left.boot > right.boot : left.count > right.count

/**
 * The code a replay is refused with, or null: from the ids alone, before any event is gathered (a range of
 * millions of events costs a sum), in the order of the replay buffer.
 */
export function replayRefusal(
  ranges: Array<{ after?: unknown; until?: unknown }> | undefined,
  boot: number,
  latestCount: number,
  limit: number,
  firstCount: number,
): string | null {
  if (!ranges || ranges.length === 0) return 'invalid_ranges'
  if (ranges.length > MAX_REPLAY_RANGES) return 'replay_limit_exceeded'
  const parsed: Array<{ after: EventId; until: EventId | null }> = []
  for (const range of ranges) {
    const after = eventIdOf(range.after)
    const until = range.until === undefined ? null : eventIdOf(range.until)
    if (!after || (range.until !== undefined && (!until || !isAfter(until, after))))
      return 'invalid_ranges'
    parsed.push({ after, until })
  }
  const ids = parsed.flatMap(({ after, until }) => (until ? [after, until] : [after]))
  if (ids.some((id) => id.boot !== boot)) return 'boot_mismatch'
  if (latestCount < 0 || ids.some((id) => id.count > latestCount)) return 'invalid_ranges'
  let asked = 0
  let oldestAsked = Number.MAX_SAFE_INTEGER
  for (const { after, until } of parsed) {
    const lastCount = until ? until.count - 1 : latestCount
    const inRange = Math.max(0, lastCount - after.count)
    asked += inRange
    if (inRange > 0) oldestAsked = Math.min(oldestAsked, after.count + 1)
  }
  if (asked > limit) return 'replay_limit_exceeded'
  // The buffer slid past the oldest event asked for
  return oldestAsked < firstCount ? 'events_unavailable' : null
}
