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
import type { HeaderMenuItem, HeaderMenuSection } from '@/components/ui/HeaderMenu.vue'
import type { JobEntry } from '@/stores/jobs'

// How the jobs are shown, the same way in the job notifications (the header's cog) and the job log
// (the Jobs page): by phase, in progress first, then finished, then stale.

export type JobPhase = 'in-progress' | 'finished' | 'stale'

export const JOB_PHASES: ReadonlyArray<{ phase: JobPhase; label: string }> = [
  { phase: 'in-progress', label: 'In progress' },
  { phase: 'finished', label: 'Finished' },
  { phase: 'stale', label: 'Stale' },
]

export function jobPhase(job: JobEntry): JobPhase {
  if (job.active || job.status === 'queued') return 'in-progress'
  // Replaced by a newer job on the same target, or its results lost on the server
  return job.stale ? 'stale' : 'finished'
}

export function jobPhaseLabel(job: JobEntry): string {
  const phase = jobPhase(job)
  return JOB_PHASES.find((candidate) => candidate.phase === phase)!.label
}

export type JobTag = JobPhase | 'canceled' | 'failed' | 'deleted'

// The tag a job shows: its phase, except a canceled or failed job, which says so (it stays in the finished
// group). A stale job is stale whatever its outcome.
export function jobTag(job: JobEntry): { tag: JobTag; label: string } {
  // Deleted from the job log: what the Library Import scan history still shows
  if (job.deleted) return { tag: 'deleted', label: 'Deleted' }
  const phase = jobPhase(job)
  if (phase === 'finished' && job.status === 'canceled')
    return { tag: 'canceled', label: 'Canceled' }
  if (phase === 'finished' && job.status === 'failed') return { tag: 'failed', label: 'Failed' }
  return { tag: phase, label: jobPhaseLabel(job) }
}

export interface JobGroup {
  phase: JobPhase
  label: string
  jobs: JobEntry[]
}

// The jobs of each phase, in phase order and newest first within it; no empty group
export function groupJobsByPhase(jobs: JobEntry[]): JobGroup[] {
  return JOB_PHASES.map(({ phase, label }) => ({
    phase,
    label,
    jobs: jobs.filter((job) => jobPhase(job) === phase).sort(newestFirst),
  })).filter((group) => group.jobs.length > 0)
}

// Newest first, whatever the kind of job; a job without a start (a running move) is the latest.
// Jobs started at the same time keep their order.
function newestFirst(left: JobEntry, right: JobEntry): number {
  const start = (job: JobEntry) =>
    job.startedAt ? new Date(job.startedAt).getTime() : Number.POSITIVE_INFINITY
  const difference = start(right) - start(left)
  return Number.isNaN(difference) ? 0 : difference
}

// A job in the cog. A running job shows a spinner, or its progress bar when it knows a
// percentage, and can be dismissed: it goes on, and is notified again when it ends. A job whose
// results the server lost (a restart) is listed but not counted as unread; one replaced while the
// user works counts like any other change.
export function toMenuItem(job: JobEntry): HeaderMenuItem {
  return {
    id: job.id,
    title: job.title,
    message: job.message,
    icon: job.icon,
    timestamp: job.startedAt,
    active: job.active,
    dismissible: true,
    spinner: job.active && job.progress == null,
    progress: job.progress,
    showProgressPercentage: job.progress != null,
    to: job.to,
    testId: job.kind === 'library-import-scan' ? 'notification-library-import-scan' : undefined,
    countsAsUnread: !job.resultsLost,
    // Going stale is news too: a scan replaced while the user works counts again
    readKey: `${job.id}\n${job.title}${job.stale ? '\nstale' : ''}`,
  }
}

export function toMenuSections(jobs: JobEntry[]): HeaderMenuSection[] {
  return groupJobsByPhase(jobs).map((group) => ({
    id: group.phase,
    label: group.label,
    items: group.jobs.map(toMenuItem),
  }))
}

const MS_PER_SECOND = 1000
const SECONDS_PER_MINUTE = 60
const MINUTES_PER_HOUR = 60
const twoDigits = (value: number) => String(value).padStart(2, '0')

// How long the job took, or has been running (against now): "45s", "2m 05s", "1h 02m"
export function jobDuration(job: JobEntry, now: number): string | null {
  if (!job.startedAt) return null
  const start = new Date(job.startedAt).getTime()
  const end = job.finishedAt ? new Date(job.finishedAt).getTime() : job.active ? now : NaN
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  const seconds = Math.max(0, Math.round((end - start) / MS_PER_SECOND))
  if (seconds < SECONDS_PER_MINUTE) return `${seconds}s`
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE)
  if (minutes < MINUTES_PER_HOUR) return `${minutes}m ${twoDigits(seconds % SECONDS_PER_MINUTE)}s`
  return `${Math.floor(minutes / MINUTES_PER_HOUR)}h ${twoDigits(minutes % MINUTES_PER_HOUR)}m`
}

// A job's start or end: the time today, else the date and time
export function formatJobTime(timestamp: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return timestamp
  const sameDay = date.toDateString() === new Date().toDateString()
  return sameDay
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
}
