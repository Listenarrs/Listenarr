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
import { onScopeDispose, ref, watch } from 'vue'
import type { JobEntry } from '@/stores/jobs'
import { jobChangeLine } from '@/utils/jobBar'
import { revealMs } from '@/utils/resultsReveal'

// A job changing state in front of the user (Jobs page, cog): its row or item greys under a line
// saying what happened, readable for the reveal's hold, then fades into its new state. Nothing is
// shown for what the user did not see change: the state a list opens in, a job that appears, a
// change while the user is not looking (isWatching is read when the change happens, so coming back
// to the tab does not replay it).
export function useJobChangeReveal(jobs: () => JobEntry[], isWatching: () => boolean) {
  // The line of each job being revealed, by job id
  const lines = ref<Record<string, string>>({})
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  // What each job was last time: only a change of these is a change of state
  let lastStates = new Map<string, string>()

  const stateOf = (jobEntry: JobEntry) => `${jobEntry.status}|${jobEntry.active}|${jobEntry.stale}`

  function reveal(jobEntry: JobEntry) {
    if (revealMs() <= 0) return
    clearTimeout(timers.get(jobEntry.id))
    lines.value = { ...lines.value, [jobEntry.id]: jobChangeLine(jobEntry) }
    timers.set(
      jobEntry.id,
      setTimeout(() => {
        const left = { ...lines.value }
        delete left[jobEntry.id]
        lines.value = left
        timers.delete(jobEntry.id)
      }, revealMs()),
    )
  }

  watch(
    jobs,
    (current) => {
      const watching = isWatching()
      const states = new Map(current.map((jobEntry) => [jobEntry.id, stateOf(jobEntry)]))
      if (watching)
        for (const jobEntry of current) {
          const before = lastStates.get(jobEntry.id)
          if (before !== undefined && before !== states.get(jobEntry.id)) reveal(jobEntry)
        }
      lastStates = states
    },
    { immediate: true },
  )

  onScopeDispose(() => timers.forEach((timer) => clearTimeout(timer)))

  return { lineOf: (jobId: string): string | null => lines.value[jobId] ?? null }
}
