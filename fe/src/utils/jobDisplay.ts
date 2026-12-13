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
import type { HeaderMenuItem, HeaderMenuSection } from '@/types/headerMenu'
import type { JobEntry } from '@/stores/jobs'
import { jobBarState } from '@/utils/jobBar'

// How the jobs are shown, the same way in the job notifications (the header's cog) and the job log
// (the Jobs page): by phase, in progress first, then finished, then stale.

export type JobPhase = 'in-progress' | 'finished' | 'stale'

export const JOB_PHASES: ReadonlyArray<{ phase: JobPhase; label: string }> = [
  { phase: 'in-progress', label: 'In progress' },
  { phase: 'finished', label: 'Finished' },
  { phase: 'stale', label: 'Stale' },
]

export function jobPhase(jobEntry: JobEntry): JobPhase {
  if (jobEntry.active) return 'in-progress'
  // Replaced by a newer job on the same target, or its results lost on the server
  return jobEntry.stale ? 'stale' : 'finished'
}

export function jobPhaseLabel(jobEntry: JobEntry): string {
  const phase = jobPhase(jobEntry)
  return JOB_PHASES.find((candidate) => candidate.phase === phase)!.label
}

export type JobTag = JobPhase | 'canceled' | 'failed'

// The tag a job shows: its phase, except a canceled or failed job, which says so (it stays in the finished
// group). A stale job is stale whatever its outcome.
export function jobTag(jobEntry: JobEntry): { tag: JobTag; label: string } {
  const phase = jobPhase(jobEntry)
  if (phase === 'finished' && jobEntry.status === 'canceled')
    return { tag: 'canceled', label: 'Canceled' }
  if (phase === 'finished' && jobEntry.status === 'failed')
    return { tag: 'failed', label: 'Failed' }
  return { tag: phase, label: jobPhaseLabel(jobEntry) }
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
    jobs: jobs.filter((jobEntry) => jobPhase(jobEntry) === phase).sort(newestFirst),
  })).filter((group) => group.jobs.length > 0)
}

// Newest first, whatever the kind of job; a job without a start (a running move) is the latest.
// Jobs started at the same time keep their order.
function newestFirst(left: JobEntry, right: JobEntry): number {
  const start = (jobEntry: JobEntry) =>
    jobEntry.startedAt ? new Date(jobEntry.startedAt).getTime() : Number.POSITIVE_INFINITY
  const difference = start(right) - start(left)
  return Number.isNaN(difference) ? 0 : difference
}

// The tag saying where a scan comes from, for what isn't the user's own: a scan joined, a scan only
// seen, and a scan of this browser that still waits behind another job. None for a scan this browser
// started and that runs, and for a move
export function jobOriginLabel(jobEntry: JobEntry): string | null {
  if (jobEntry.origin === 'joined') return 'Joined'
  if (jobEntry.origin === 'elsewhere') return 'Another browser'
  const waitsBehindAnother = jobEntry.status === 'queued' || jobEntry.status === 'waiting'
  return jobEntry.origin === 'here' && waitsBehindAnother ? 'Queued' : null
}

// Where a job comes from, from this browser's point of view: any tab of this browser (a scan of its
// own that still waits behind another job included), the scan it joined, the scan only seen from
// another browser, or the server (a library move)
export function jobSourceLabel(jobEntry: JobEntry): string {
  if (jobEntry.origin === 'joined') return 'Joined'
  if (jobEntry.origin === 'elsewhere') return 'Another browser'
  return jobEntry.origin === 'here' ? 'This browser' : 'Server'
}

// What a screen reader says of an entry: its title and its tag ("Scan of X, joined")
export function titleWithTag(title: string, tag: string | null | undefined): string {
  return tag ? `${title}, ${tag.toLowerCase()}` : title
}

// A job in the cog. A running job shows a spinner, or its progress bar when it knows a
// percentage, and can be dismissed: it goes on, and a scan is notified again when it ends (a move
// leaves the log once done, so it does not come back). A job whose results the server lost (a
// restart), or one of another browser still as the page found it when it opened, is listed but not
// counted as unread. A scan replaced by a newer one is not news again: the newer scan is.
export function toMenuItem(jobEntry: JobEntry): HeaderMenuItem {
  return {
    id: jobEntry.id,
    title: jobEntry.title,
    message: jobEntry.message,
    icon: jobEntry.icon,
    timestamp: jobEntry.startedAt,
    active: jobEntry.active,
    dismissible: true,
    spinner: jobEntry.active && jobEntry.progress == null,
    progress: jobEntry.progress,
    showProgressPercentage: jobEntry.progress != null,
    to: jobEntry.to,
    tag: jobOriginLabel(jobEntry) ?? undefined,
    job: jobEntry,
    testId:
      jobEntry.kind === 'library-import-scan' ? 'notification-library-import-scan' : undefined,
    countsAsUnread: !jobEntry.resultsLost && !jobEntry.foundAtOpen,
    // Coming to wait for the user is news: the read mark is for what the job was when read, so a scan
    // asking a question counts again. Going stale is not: a scan replaced by a newer scan of its folder
    // is the newer scan's news, which the cog counts once
    readKey: `${jobEntry.id}\n${jobEntry.title}${jobEntry.status === 'waiting' ? '\nwaiting' : ''}`,
  }
}

// Where the jobs read in the cog are kept: the Jobs page marks them read too
export const JOBS_MENU_READ_STORAGE_KEY = 'listenarr.jobs.read'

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
const twoDigits = (amount: number) => String(amount).padStart(2, '0')

// How long the job took, or has been running (against now): "45s", "2m 05s", "1h 02m"
export function jobDuration(jobEntry: JobEntry, now: number): string | null {
  if (!jobEntry.startedAt) return null
  const start = new Date(jobEntry.startedAt).getTime()
  const end = jobEntry.finishedAt
    ? new Date(jobEntry.finishedAt).getTime()
    : jobEntry.active
      ? now
      : NaN
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  const seconds = Math.max(0, Math.round((end - start) / MS_PER_SECOND))
  if (seconds < SECONDS_PER_MINUTE) return `${seconds}s`
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE)
  if (minutes < MINUTES_PER_HOUR) return `${minutes}m ${twoDigits(seconds % SECONDS_PER_MINUTE)}s`
  return `${Math.floor(minutes / MINUTES_PER_HOUR)}h ${twoDigits(minutes % MINUTES_PER_HOUR)}m`
}

// A time that can't be read (saved by another version, or a hand edit)
const UNREADABLE_TIME = '-'

// The time of day of a moment, hours and minutes, as the scans name it ("10:40")
export function formatClockTime(timestamp: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return UNREADABLE_TIME
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

// A job's start or end: the time today, else the date and time
export function formatJobTime(timestamp: string): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return timestamp
  const sameDay = date.toDateString() === new Date().toDateString()
  return sameDay
    ? formatClockTime(timestamp)
    : date.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
}

// Everything the Jobs page shows of a job, as one lowercase text the filter looks into: the one
// place to extend when a column or a sentence is added, so a field cannot be forgotten. What the
// row's cells say (title, description, details, source, times, duration), its section, the state its
// bar is named by, and the sentences behind its buttons (why it cannot be canceled, cleared or opened)
export function jobSearchText(jobEntry: JobEntry, now: number): string {
  return [
    jobEntry.title,
    jobEntry.description,
    jobEntry.message,
    jobSourceLabel(jobEntry),
    jobEntry.startedAt ? formatJobTime(jobEntry.startedAt) : undefined,
    jobEntry.finishedAt ? formatJobTime(jobEntry.finishedAt) : undefined,
    jobDuration(jobEntry, now),
    jobPhaseLabel(jobEntry),
    jobBarState(jobEntry),
    jobEntry.cancelBlockedReason,
    jobEntry.clearBlockedReason,
    jobEntry.action?.label,
    jobEntry.action?.disabledReason,
  ]
    .filter((part): part is string => !!part)
    .join(' ')
    .toLowerCase()
}
