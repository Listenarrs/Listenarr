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
import { LATEST_CHECK_INTERVAL_MS } from '@/services/jobEvents/jobEventConstants'
import { compareJobEventIds, parseJobEventId } from '@/services/jobEvents/jobEventId'
import type { LatestAnswer } from '@/services/jobEvents/jobEventTypes'
import type { ServiceContext } from '@/services/jobEvents/jobEventState'

// A lost last event leaves no gap to notice: a visible tab asks the server for each type's latest event
// id every LATEST_CHECK_INTERVAL_MS, and catches up (or resyncs, after a restart) when it is ahead

export async function checkLatest(ctx: ServiceContext): Promise<void> {
  const [anyType] = ctx.types.keys()
  if (!anyType) return
  const epoch = ctx.epoch()
  let latest: LatestAnswer
  try {
    latest = await ctx.ask<LatestAnswer>(anyType, 'latest', {})
  } catch {
    // The next check asks again
    return
  }
  // Stopped meanwhile (the user signed out): the answer is about a session that is over, and a service
  // that holds no state must not resync from it
  if (ctx.epoch() !== epoch) return
  ctx.replayLimit.value = latest.eventReplayLimit
  for (const state of ctx.types.values()) {
    if (state.busy || state.outOfSync || ctx.isFirstSyncing(state)) continue
    if (state.last === null) {
      void ctx.resync(state, 'no event applied yet')
      continue
    }
    if (latest.bootTimestamp !== state.last.boot) {
      void ctx.resync(state, 'the server restarted')
      continue
    }
    const latestId = parseJobEventId(latest.latestEventIds[state.jobType])
    if (latestId && compareJobEventIds(latestId, state.last) > 0)
      void ctx.catchUp(state, { fromLast: true })
  }
}

// While the tab is visible only: a hidden tab catches up when it is shown again
export function startPeriodicCheck(ctx: ServiceContext): () => void {
  const timer = setInterval(() => {
    if (ctx.deps.isVisible()) void checkLatest(ctx)
  }, LATEST_CHECK_INTERVAL_MS)
  return () => clearInterval(timer)
}
