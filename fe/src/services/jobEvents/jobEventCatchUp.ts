/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import {
  compareJobEventIds,
  formatJobEventId,
  parseJobEventId,
} from '@/services/jobEvents/jobEventId'
import {
  JobEventRequestError,
  REPLAY_REFUSAL_CODES,
  type JobEventEnvelope,
  type LatestAnswer,
  type ReplayAnswer,
  type ReplayRange,
} from '@/services/jobEvents/jobEventTypes'
import type { ServiceContext, TypeState } from '@/services/jobEvents/jobEventState'

// A tab that missed events asks the server for them in one batch: one range per gap it saw, or one open
// range after its last event (a reconnection, the tab shown again, the periodic check). When it can't
// (too many events, the server no longer has them, the request fails, a gap is left), it resyncs

interface ReplayPlan {
  ranges: ReplayRange[]
  // The events the gaps hold, known when the held events show them; null for an open range
  missing: number | null
}

function sortedHeld(state: TypeState): JobEventEnvelope[] {
  const seen = new Set<string>()
  return state.held
    .filter((held) => !seen.has(held.eventId) && !!seen.add(held.eventId))
    .sort((a, b) => compareJobEventIds(parseJobEventId(a.eventId)!, parseJobEventId(b.eventId)!))
}

// One range per gap between what the tab applied and what it holds, counted with the consecutive counts
function planRanges(state: TypeState, fromLast: boolean): ReplayPlan {
  const ranges: ReplayRange[] = []
  let missing: number | null = 0
  let before = state.last!
  for (const held of sortedHeld(state)) {
    const heldId = parseJobEventId(held.eventId)!
    if (heldId.boot === before.boot && heldId.count > before.count + 1) {
      ranges.push({ after: formatJobEventId(before), until: held.eventId })
      missing += heldId.count - before.count - 1
    }
    if (compareJobEventIds(heldId, before) > 0) before = heldId
  }
  if (fromLast) {
    ranges.push({ after: formatJobEventId(before) })
    missing = null
  }
  return { ranges, missing }
}

// A catch-up asked for by the tab (a gap, a reconnection, the tab shown again): when it cannot fill the
// gap, it resyncs
export async function catchUpType(
  ctx: ServiceContext,
  state: TypeState,
  options: { fromLast?: boolean } = {},
): Promise<void> {
  const reason = await catchUpOnce(ctx, state, options)
  if (reason) await ctx.resync(state, reason)
}

// The catch-up itself: null when it is done (or no longer this one's), else why a resync is needed. It
// never starts the resync: a resync's own series catches up too, and waiting on a resync there is
// waiting on itself (the series decides what its failed catch-up costs)
export async function catchUpOnce(
  ctx: ServiceContext,
  state: TypeState,
  options: { fromLast?: boolean } = {},
): Promise<string | null> {
  if (state.busy || state.outOfSync) return null
  // Synced before the boot's first event: no id to replay from (a range needs a real event id)
  if (state.last!.count < 0) return catchUpWithoutId(ctx, state)
  const plan = planRanges(state, options.fromLast === true)
  if (plan.ranges.length === 0) {
    // Nothing missing: what was held is in order, or already known
    ctx.playInOrder(state, drain(state))
    return null
  }
  if (plan.missing !== null && plan.missing > ctx.replayLimit.value) {
    return `${plan.missing} events missed, past the replay limit`
  }
  state.busy = 'catchUp'
  const epoch = ctx.epoch()
  // Stopped, or taken over by a resync (the server dropped events while the replay was on its way): the
  // type is no longer this catch-up's, and what it fetched is older than what the resync fetches
  const overtaken = () => ctx.epoch() !== epoch || state.busy !== 'catchUp'
  let replayed: JobEventEnvelope[]
  try {
    replayed = (await ctx.ask<ReplayAnswer>(state.jobType, 'replay', { ranges: plan.ranges }))
      .events
  } catch (error) {
    if (overtaken()) return null
    state.busy = null
    const refusal = error instanceof JobEventRequestError ? error.code : null
    const reason =
      refusal && (REPLAY_REFUSAL_CODES as readonly string[]).includes(refusal)
        ? `the replay was refused: ${refusal}`
        : 'the replay failed'
    ctx.deps.log.warn(`[jobEvents] ${state.jobType}: ${reason}; resyncing`)
    return reason
  }
  if (overtaken()) return null
  // What came while the replay was on its way is played after it, in id order
  const events = [...replayed, ...drain(state)]
  state.busy = null
  return ctx.playInOrder(state, events) ? null : 'a gap is left after the replay'
}

// With no event applied yet in this boot the tab asks what the server has: the same boot and no event of
// the type is a server as quiet as the tab knew (nothing was missed, and a resync every time the tab is
// shown or reconnects would fill the window of resyncs); events, or a newer boot, leave no id to replay
// from, so the tab resyncs
async function catchUpWithoutId(ctx: ServiceContext, state: TypeState): Promise<string | null> {
  state.busy = 'catchUp'
  const epoch = ctx.epoch()
  const overtaken = () => ctx.epoch() !== epoch || state.busy !== 'catchUp'
  let latest: LatestAnswer
  try {
    latest = await ctx.ask<LatestAnswer>(state.jobType, 'latest', {})
  } catch {
    if (overtaken()) return null
    state.busy = null
    return 'the latest event could not be asked'
  }
  if (overtaken()) return null
  state.busy = null
  if (latest.bootTimestamp !== state.last!.boot) return 'the server restarted'
  if (latest.latestEventIds[state.jobType]) return 'events came since the tab synced'
  // An event held with a gap before it (the server's answer predates it) is not played: a resync
  return ctx.playInOrder(state, drain(state)) ? null : 'a gap is left before the held events'
}

// Takes the held events out, in id order
function drain(state: TypeState): JobEventEnvelope[] {
  const events = sortedHeld(state)
  state.held = []
  return events
}
