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
  RESYNC_DELAY_FACTOR,
  RESYNC_FIRST_DELAY_MS,
  RESYNC_MAX_DELAY_MS,
  RESYNC_MAX_PER_WINDOW,
  RESYNC_MAX_TRIES,
  RESYNC_WINDOW_MS,
} from '@/services/jobEvents/jobEventConstants'
import { parseJobEventId } from '@/services/jobEvents/jobEventId'
import type { ResyncAnswer } from '@/services/jobEvents/jobEventTypes'
import type { ServiceContext, TypeState } from '@/services/jobEvents/jobEventState'

// A resync fetches a type's whole state, as a new browser does. When it fails it is tried again after a
// delay that grows, a number of times in a row; then the tab stops trying and says it is out of sync (the
// red message, with Sync now). Resyncs too close to each other count as failed tries, so a server that
// keeps changing its mind cannot make a loop

const running = new WeakMap<TypeState, Promise<void>>()

export function retryDelayMs(failedTries: number): number {
  return Math.min(
    RESYNC_FIRST_DELAY_MS * RESYNC_DELAY_FACTOR ** (failedTries - 1),
    RESYNC_MAX_DELAY_MS,
  )
}

// The state a sync left: where the server's events stood. No event yet: the next expected is count 0
function lastOfAnswer(answer: ResyncAnswer) {
  return parseJobEventId(answer.latestEventId) ?? { boot: answer.bootTimestamp, count: -1 }
}

function windowIsFull(ctx: ServiceContext, state: TypeState): boolean {
  const since = ctx.deps.now() - RESYNC_WINDOW_MS
  state.resyncTimes = state.resyncTimes.filter((time) => time > since)
  return state.resyncTimes.length >= RESYNC_MAX_PER_WINDOW
}

function refreshStatus(ctx: ServiceContext) {
  ctx.status.outOfSync = [...ctx.types.values()].some((state) => state.outOfSync)
}

// One try: false when the fetch failed
async function tryOnce(ctx: ServiceContext, state: TypeState): Promise<boolean> {
  try {
    const answer = await state.handler.resync()
    ctx.replayLimit.value = answer.eventReplayLimit
    state.last = lastOfAnswer(answer)
    state.known.clear()
    return true
  } catch (error) {
    ctx.deps.log.warn(`[jobEvents] ${state.jobType}: the resync failed`, error)
    return false
  }
}

// Runs the series for a type: its tries, then the held events, or the out-of-sync state. One series per
// type at a time; a request made while it runs joins it
export function resyncType(ctx: ServiceContext, state: TypeState, reason: string): Promise<void> {
  const current = running.get(state)
  if (current) {
    state.resyncAgain = true
    return current
  }
  ctx.deps.log.debug(`[jobEvents] ${state.jobType}: resync (${reason})`)
  const series = runSeries(ctx, state).finally(() => running.delete(state))
  running.set(state, series)
  return series
}

async function runSeries(ctx: ServiceContext, state: TypeState): Promise<void> {
  state.busy = 'resync'
  state.outOfSync = false
  // Resyncs asked for too close to each other (not the tries of one series) count as failed tries: the
  // series waits, and fetches once the window has room
  let counted = false
  const enter = () => {
    if (counted) return true
    if (windowIsFull(ctx, state)) {
      ctx.deps.log.warn(`[jobEvents] ${state.jobType}: too many resyncs in a short time`)
      return false
    }
    state.resyncTimes.push(ctx.deps.now())
    counted = true
    return true
  }
  for (let attempt = 1; attempt <= RESYNC_MAX_TRIES; attempt++) {
    ctx.status.trying = { attempt, of: RESYNC_MAX_TRIES, nextTryAt: null }
    state.resyncAgain = false
    if (enter() && (await tryOnce(ctx, state))) {
      // The answer may predate what was held: if the held queue filled, ask again
      if (state.resyncAgain) {
        state.held = []
        attempt--
        continue
      }
      state.busy = null
      ctx.status.trying = null
      refreshStatus(ctx)
      const held = state.held
      state.held = []
      if (!ctx.playInOrder(state, held)) await ctx.catchUp(state)
      return
    }
    if (attempt === RESYNC_MAX_TRIES) break
    const delay = retryDelayMs(attempt)
    ctx.status.trying = { attempt, of: RESYNC_MAX_TRIES, nextTryAt: ctx.deps.now() + delay }
    await ctx.sleep(delay)
  }
  // Out of sync: the stores keep their last state, events are held (the newest) and not applied
  state.busy = null
  state.outOfSync = true
  ctx.status.trying = null
  refreshStatus(ctx)
}

// Sync now, or a reconnection: a new series for every type that gave up
export function resyncOutOfSyncTypes(ctx: ServiceContext) {
  for (const state of ctx.types.values())
    if (state.outOfSync) void resyncType(ctx, state, 'a new series was asked for')
}
