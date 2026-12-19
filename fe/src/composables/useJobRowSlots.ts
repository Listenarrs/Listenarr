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
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import type { JobEntry } from '@/stores/jobs'
import { JOB_PHASES, type JobGroup, type JobPhase } from '@/utils/jobDisplay'
import { jobRowSlotMs } from '@/utils/jobRowSlot'
import type { DataGridSection } from '@/components/ui/list-page/DataGrid.vue'

// The rooms of the Jobs page's rows. A job entering a section in front of the user (it appears, or
// its state moved it) gets an empty room that opens smoothly before it is revealed in it; the room
// it leaves stays, emptied, until it has closed. Nothing else changes the table's size, and the rows
// below slide instead of jumping. Nothing opens or closes for what the user did not see (the state
// the page opens in, a hidden tab) nor for a user who asked for less motion.
// What follows a job's id in its ghost's
const GHOST_SUFFIX = '#leaving'

// `isSynced`: false while the list the page opens on is still on its way; what it brings is the state the
// page opens in, not jobs that appear
export function useJobRowSlots(
  groups: () => JobGroup[],
  isWatching: () => boolean,
  isSynced: () => boolean = () => true,
) {
  // The jobs whose room is opening
  const entering = shallowRef(new Set<string>())
  // The sections that are opening
  const opening = shallowRef(new Set<JobPhase>())
  // The rooms closing: the job as it was, where it was
  const leaving = shallowRef<Array<{ ghost: JobEntry; phase: JobPhase; index: number }>>([])
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let lastPlaces = new Map<string, { phase: JobPhase; index: number; job: JobEntry }>()
  let started = false

  // A ghost is a job's old self in its old room: its own id, so it never answers for the real job
  const ghostId = (jobId: string) => `${jobId}${GHOST_SUFFIX}`

  function later(action: () => void, ms: number) {
    const timer = setTimeout(() => {
      timers.delete(timer)
      action()
    }, ms)
    timers.add(timer)
  }

  function mark<T>(set: { value: Set<T> }, item: T, ms: number) {
    set.value = new Set(set.value).add(item)
    later(() => {
      const left = new Set(set.value)
      left.delete(item)
      set.value = left
    }, ms)
  }

  watch(
    () => [groups(), isSynced()] as const,
    ([current, synced]) => {
      const places = new Map<string, { phase: JobPhase; index: number; job: JobEntry }>()
      for (const group of current)
        group.jobs.forEach((job, index) => places.set(job.id, { phase: group.phase, index, job }))
      const slotMs = jobRowSlotMs()
      if (started && slotMs > 0 && isWatching()) {
        const phasesBefore = new Set([...lastPlaces.values()].map((place) => place.phase))
        for (const [id, place] of places) {
          const before = lastPlaces.get(id)
          if (before?.phase === place.phase) continue
          mark(entering, id, slotMs)
          if (!phasesBefore.has(place.phase)) mark(opening, place.phase, slotMs)
        }
        for (const [id, before] of lastPlaces) {
          if (places.get(id)?.phase === before.phase) continue
          const ghost = { ...before.job, id: ghostId(id) }
          leaving.value = [...leaving.value, { ghost, phase: before.phase, index: before.index }]
          later(() => {
            leaving.value = leaving.value.filter((closing) => closing.ghost !== ghost)
          }, slotMs)
        }
      }
      lastPlaces = places
      if (synced) started = true
    },
    { immediate: true },
  )

  onScopeDispose(() => timers.forEach((timer) => clearTimeout(timer)))

  // The grid's sections: the real ones, each with the rooms closing in it, and the sections left
  // with nothing but closing rooms, closing too. Their counts are the real ones.
  const sections = computed<DataGridSection<JobEntry>[]>(() =>
    JOB_PHASES.flatMap(({ phase, label }) => {
      const jobs = groups().find((group) => group.phase === phase)?.jobs ?? []
      const closing = leaving.value.filter((room) => room.phase === phase)
      if (jobs.length === 0 && closing.length === 0) return []
      const rows = [...jobs]
      for (const room of closing) rows.splice(Math.min(room.index, rows.length), 0, room.ghost)
      return [
        {
          id: phase,
          label,
          rows,
          count: jobs.length,
          slot: jobs.length === 0 ? 'closing' : opening.value.has(phase) ? 'opening' : undefined,
        } satisfies DataGridSection<JobEntry>,
      ]
    }),
  )

  return {
    sections,
    isEntering: (job: JobEntry) => entering.value.has(job.id),
    isLeaving: (job: JobEntry) => job.id.endsWith(GHOST_SUFFIX),
  }
}
