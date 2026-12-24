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
import type { JobEntry } from '@/stores/jobs'
import type { StatusTone } from '@/components/base/StatusBar.vue'
import type { LegendEntry } from '@/components/domain/bookMatch/MatchLegend.vue'

// What a job's bar says, on the Jobs page and in the cog: the colour of its state, how far it is
// filled, and the name of the state for assistive technology. The colours are the Repair bar's.

export type JobBarState = 'waiting' | 'running' | 'done' | 'failed' | 'canceled' | 'stale'

export interface JobBarLook {
  state: JobBarState
  tone: StatusTone
  // Breathing: something runs
  isBreathing: boolean
  // From 0 to 100; undefined: a solid bar (a scan has no percentage to show while it runs)
  percent?: number
}

const FULL = 100

export function jobBarState(jobEntry: JobEntry): JobBarState {
  // Stale wins: a replaced scan is stale whatever its outcome
  if (jobEntry.stale) return 'stale'
  if (jobEntry.active) {
    return jobEntry.status === 'queued' || jobEntry.status === 'waiting' ? 'waiting' : 'running'
  }
  if (jobEntry.status === 'failed') return 'failed'
  if (jobEntry.status === 'canceled') return 'canceled'
  return 'done'
}

export function jobBarLook(jobEntry: JobEntry): JobBarLook {
  const state = jobBarState(jobEntry)
  switch (state) {
    case 'waiting':
      // A solid violet bar that breathes: waiting is not nothing, and an empty fill would show none
      return { state, tone: 'waiting', isBreathing: true }
    case 'running':
      // A scan has no percentage to show while it runs: a solid bar
      return { state, tone: 'progress', isBreathing: true }
    case 'done':
      return { state, tone: 'success', isBreathing: false, percent: FULL }
    case 'failed':
      return { state, tone: 'error', isBreathing: false, percent: FULL }
    case 'canceled':
      return { state, tone: 'warning', isBreathing: false, percent: FULL }
    case 'stale':
      return { state, tone: 'idle', isBreathing: false, percent: FULL }
  }
}

// The state in words, as a row or an item says it beside its bar
export const JOB_BAR_STATE_LABEL: Record<JobBarState, string> = {
  waiting: 'Waiting',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  canceled: 'Canceled',
  stale: 'Stale',
}

// The legend under the bars: one entry per state, in the bars' colours
export const JOB_BAR_LEGEND: LegendEntry[] = [
  { tone: 'waiting', label: 'Waiting' },
  { tone: 'progress', label: 'Running' },
  { tone: 'success', label: 'Done' },
  { tone: 'error', label: 'Failed' },
  { tone: 'warning', label: 'Canceled' },
  { tone: 'idle', label: 'Stale' },
]

// What the line of a job's reveal says: the job's new state, with what it found or why it failed
export function jobChangeLine(jobEntry: JobEntry): string {
  if (jobEntry.stale)
    return jobEntry.resultsLost
      ? 'The server no longer has its results'
      : 'Replaced by a newer scan'
  const endedWithDetail = !jobEntry.active && ['done', 'failed'].includes(jobEntry.status)
  // The message leads with the outcome ("3 unmatched books", the failure's reason), then the
  // job's details
  const outcome = jobEntry.message.split(DETAILS_SEPARATOR)[0]
  return endedWithDetail && outcome ? `${jobEntry.title}: ${outcome}` : jobEntry.title
}

const DETAILS_SEPARATOR = ' · '
