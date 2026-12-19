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
import { jobPhase } from '@/utils/jobDisplay'
import { jobRowSlotMs } from '@/utils/jobRowSlot'

// A job changing state in front of the user (Jobs page, cog): its row or item greys under a line
// saying what happened, readable for the reveal's hold, then fades into its new state. Nothing is
// shown for what the user did not see change: the state a list opens in, a job that appears, a
// change while the user is not looking (isWatching is read when the change happens, so coming back
// to the tab does not replay it).
// With slots (the Jobs page: a row's room opens first), a job entering a section is revealed once its
// room is open, and one that appears is revealed too; without (the cog), neither waits nor appears.
export function useJobChangeReveal(
  jobs: () => JobEntry[],
  isWatching: () => boolean,
  // `isSynced`: false while the list the page opens on is still on its way: what it brings is the
  // state the page opens in, not jobs that appear
  options: { slots?: boolean; isSynced?: () => boolean } = {},
) {
  // The line of each job being revealed, by job id
  const lines = ref<Record<string, string>>({})
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  // What each job was last time: only a change of these is a change of state
  let lastStates = new Map<string, string>()
  let lastPhases = new Map<string, string>()
  let started = false

  const stateOf = (jobEntry: JobEntry) => `${jobEntry.status}|${jobEntry.active}|${jobEntry.stale}`

  // The line shows after the room: the time its room takes to open, when the job entered a section
  function reveal(jobEntry: JobEntry, waitMs: number) {
    if (revealMs() <= 0) return
    clearTimeout(timers.get(jobEntry.id))
    const line = jobChangeLine(jobEntry)
    const show = () => {
      lines.value = { ...lines.value, [jobEntry.id]: line }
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
    if (waitMs > 0) timers.set(jobEntry.id, setTimeout(show, waitMs))
    else show()
  }

  watch(
    () => [jobs(), options.isSynced?.() ?? true] as const,
    ([current, synced]) => {
      const watching = isWatching()
      const states = new Map(current.map((jobEntry) => [jobEntry.id, stateOf(jobEntry)]))
      const phases = new Map(current.map((jobEntry) => [jobEntry.id, jobPhase(jobEntry)]))
      if (watching)
        for (const jobEntry of current) {
          const before = lastStates.get(jobEntry.id)
          const appeared = options.slots && started && before === undefined
          if (!appeared && (before === undefined || before === states.get(jobEntry.id))) continue
          const entered = options.slots && lastPhases.get(jobEntry.id) !== phases.get(jobEntry.id)
          reveal(jobEntry, entered ? jobRowSlotMs() : 0)
        }
      lastStates = states
      lastPhases = phases
      if (synced) started = true
    },
    { immediate: true },
  )

  onScopeDispose(() => timers.forEach((timer) => clearTimeout(timer)))

  return { lineOf: (jobId: string): string | null => lines.value[jobId] ?? null }
}
