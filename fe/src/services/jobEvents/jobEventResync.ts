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
  RESYNC_MAX_REPEATS,
  RESYNC_MAX_TRIES,
  RESYNC_WINDOW_MS,
} from '@/services/jobEvents/jobEventConstants'
import { catchUpOnce } from '@/services/jobEvents/jobEventCatchUp'
import { compareJobEventIds, parseJobEventId } from '@/services/jobEvents/jobEventId'
import type { ResyncAnswer } from '@/services/jobEvents/jobEventTypes'
import type { ServiceContext, TypeState } from '@/services/jobEvents/jobEventState'

// A resync fetches a type's whole state, as a new browser does. When it fails it is tried again after a
// delay that grows, a number of times in a row; then the tab stops trying and says it is out of sync (the
// red message, with Sync now). Resyncs too close to each other count as failed tries, so a server that
// keeps changing its mind cannot make a loop

const running = new WeakMap<TypeState, Promise<void>>()

// A stop leaves the series running as they are; the next start must not join one
export function forgetSeries(state: TypeState) {
  running.delete(state)
}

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

// One try: whether the fetch worked, failed, or was overtaken by a stop (its answer is then not written)
async function tryOnce(
  ctx: ServiceContext,
  state: TypeState,
  epoch: number,
): Promise<'done' | 'failed' | 'stopped'> {
  try {
    const answer = await state.handler.resync(() => ctx.epoch() === epoch)
    if (ctx.epoch() !== epoch) return 'stopped'
    ctx.replayLimit.value = answer.eventReplayLimit
    state.last = lastOfAnswer(answer)
    state.known.clear()
    return 'done'
  } catch (error) {
    if (ctx.epoch() !== epoch) return 'stopped'
    ctx.deps.log.warn(`[jobEvents] ${state.jobType}: the resync failed`, error)
    return 'failed'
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
  const series: Promise<void> = runSeries(ctx, state).finally(() => {
    if (running.get(state) === series) running.delete(state)
  })
  running.set(state, series)
  return series
}

// A resync asked for while the series ran joined it: what it fetched may predate the reason, so the
// series fetches once more (what was held is dropped, the new fetch covers it). A store that fails on
// every event asks every time: past a few repeats in a row the ask counts as a failed try (it waits)
function askedAgain(state: TypeState, repeats: number): 'no' | 'again' | 'too-often' {
  if (!state.resyncAgain) return 'no'
  state.busy = 'resync'
  if (repeats >= RESYNC_MAX_REPEATS) {
    state.resyncAgain = false
    return 'too-often'
  }
  state.held = []
  return 'again'
}

// The delay before the next try: false when a stop came meanwhile
async function waitForNextTry(
  ctx: ServiceContext,
  state: TypeState,
  epoch: number,
  attempt: number,
): Promise<boolean> {
  const delay = retryDelayMs(attempt)
  ctx.status.trying = { attempt, of: RESYNC_MAX_TRIES, nextTryAt: ctx.deps.now() + delay }
  state.busy = 'resync'
  await ctx.sleep(delay)
  return ctx.epoch() === epoch
}

async function runSeries(ctx: ServiceContext, state: TypeState): Promise<void> {
  const epoch = ctx.epoch()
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
  let repeats = 0
  // What the series does after an ask for another fetch: repeat the try, or (too often) wait as after a
  // failed one
  const afterAsk = (): 'no' | 'again' | 'too-often' => {
    const asked = askedAgain(state, repeats)
    if (asked === 'again') repeats++
    return asked
  }
  for (let attempt = 1; attempt <= RESYNC_MAX_TRIES; attempt++) {
    ctx.status.trying = { attempt, of: RESYNC_MAX_TRIES, nextTryAt: null }
    state.resyncAgain = false
    const tried = enter() ? await tryOnce(ctx, state, epoch) : 'failed'
    if (tried === 'stopped') return
    if (tried === 'done') {
      // The answer may predate what was held: if the held queue filled, ask again
      const askedOnFetch = afterAsk()
      if (askedOnFetch === 'again') {
        attempt--
        continue
      }
      if (askedOnFetch === 'too-often') {
        if (!(await waitForNextTry(ctx, state, epoch, attempt))) return
        continue
      }
      state.busy = null
      ctx.status.trying = null
      refreshStatus(ctx)
      const held = state.held
      state.held = []
      const complete = ctx.playInOrder(state, held)
      // A store that failed to apply a held event asks for a resync while it plays them
      const askedOnPlay = afterAsk()
      if (askedOnPlay === 'again') {
        attempt--
        continue
      }
      if (askedOnPlay === 'too-often') {
        if (!(await waitForNextTry(ctx, state, epoch, attempt))) return
        continue
      }
      if (complete) return
      // A gap is left between the fetched state and what was held: the held events show it, so they
      // go back (those the fetch did not already cover) for the catch-up to ask what is between
      const last = state.last!
      state.held = held.filter((event) => {
        const id = parseJobEventId(event.eventId)
        return !!id && compareJobEventIds(id, last) > 0
      })
      // Never a resync from here: it would wait on this very series. A catch-up that needs one is a
      // failed try, and the series goes round again
      // (A stop during it makes its reason null: it checks that itself)
      const reason = await catchUpOnce(ctx, state)
      // The held events may have filled up during its replay
      const askedOnCatchUp = afterAsk()
      if (askedOnCatchUp === 'again') {
        attempt--
        continue
      }
      if (askedOnCatchUp === 'too-often') {
        if (!(await waitForNextTry(ctx, state, epoch, attempt))) return
        continue
      }
      if (!reason) return
      ctx.deps.log.warn(
        `[jobEvents] ${state.jobType}: the catch-up after the resync failed: ${reason}`,
      )
      state.busy = 'resync'
    }
    if (attempt === RESYNC_MAX_TRIES) break
    if (!(await waitForNextTry(ctx, state, epoch, attempt))) return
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
