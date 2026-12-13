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
import { describe, expect, it } from 'vitest'
import type { JobEntry } from '@/stores/jobs'
import {
  formatClockTime,
  groupJobsByPhase,
  jobTag,
  jobDuration,
  jobOriginLabel,
  jobPhase,
  toMenuItem,
  toMenuSections,
} from '@/utils/jobDisplay'

function job(overrides: Partial<JobEntry> = {}): JobEntry {
  return {
    id: 'scan-a',
    kind: 'library-import-scan',
    title: 'Scanning Audiobooks A for unmatched files',
    description: 'Scan root dir: /srv/a',
    message: 'Library Import · started at 10:40',
    status: 'running',
    active: true,
    startedAt: '2026-08-08T10:40:00Z',
    cancelable: true,
    stale: false,
    to: { name: 'library-import', query: { rootFolder: '7' } },
    icon: 'ph ph-folder-open',
    ...overrides,
  }
}

const ended = (overrides: Partial<JobEntry> = {}) =>
  job({ status: 'done', active: false, cancelable: false, ...overrides })

describe('jobPhase', () => {
  it('puts a running or queued job in progress', () => {
    expect(jobPhase(job())).toBe('in-progress')
    // A queued job is active (a queued move is)
    expect(jobPhase(job({ status: 'queued' }))).toBe('in-progress')
  })

  it('puts a job that ended, whatever its outcome, in finished', () => {
    expect(jobPhase(ended())).toBe('finished')
    expect(jobPhase(ended({ status: 'failed' }))).toBe('finished')
    expect(jobPhase(ended({ status: 'canceled' }))).toBe('finished')
  })

  it('puts a stale job (replaced, or its results lost) in stale', () => {
    expect(jobPhase(ended({ stale: true }))).toBe('stale')
  })
})

describe('jobTag', () => {
  it('labels a job with its phase, and a canceled or failed one as such', () => {
    expect(jobTag(job())).toEqual({ tag: 'in-progress', label: 'In progress' })
    expect(jobTag(ended())).toEqual({ tag: 'finished', label: 'Finished' })
    expect(jobTag(ended({ status: 'failed' }))).toEqual({ tag: 'failed', label: 'Failed' })
    expect(jobTag(ended({ status: 'canceled' }))).toEqual({ tag: 'canceled', label: 'Canceled' })
    // Replaced or its results lost: stale first
    expect(jobTag(ended({ status: 'canceled', stale: true }))).toEqual({
      tag: 'stale',
      label: 'Stale',
    })
  })

  it('keeps a canceled job in the finished group', () => {
    expect(groupJobsByPhase([ended({ status: 'canceled' })]).map((group) => group.phase)).toEqual([
      'finished',
    ])
  })
})

describe('groupJobsByPhase', () => {
  it('groups in progress, finished then stale, keeping the order within each, without empty groups', () => {
    const jobs = [
      ended({ id: 'stale-1', stale: true }),
      ended({ id: 'done-1' }),
      job({ id: 'run-1' }),
      ended({ id: 'done-2', status: 'failed' }),
    ]

    const groups = groupJobsByPhase(jobs)

    expect(groups.map((group) => [group.phase, group.label, group.jobs.map((j) => j.id)])).toEqual([
      ['in-progress', 'In progress', ['run-1']],
      ['finished', 'Finished', ['done-1', 'done-2']],
      ['stale', 'Stale', ['stale-1']],
    ])
    expect(groupJobsByPhase([ended()]).map((group) => group.phase)).toEqual(['finished'])
    expect(groupJobsByPhase([])).toEqual([])
  })

  it('puts the newest first within each group, whatever the kind of job', () => {
    const groups = groupJobsByPhase([
      ended({ id: 'scan-early', startedAt: '2026-08-08T10:00:00Z' }),
      ended({ id: 'move-late', kind: 'move', startedAt: '2026-08-08T11:00:00Z' }),
      job({ id: 'scan-running', startedAt: '2026-08-08T10:30:00Z' }),
      // A running move knows no start: it is the latest news
      job({ id: 'move', kind: 'move', startedAt: undefined }),
    ])

    expect(groups.map((group) => group.jobs.map((j) => j.id))).toEqual([
      ['move', 'scan-running'],
      ['move-late', 'scan-early'],
    ])
  })
})

describe('toMenuItem', () => {
  it('shows a running job with a spinner, or its progress bar when it knows a percentage', () => {
    expect(toMenuItem(job())).toMatchObject({
      id: 'scan-a',
      title: 'Scanning Audiobooks A for unmatched files',
      message: 'Library Import · started at 10:40',
      timestamp: '2026-08-08T10:40:00Z',
      active: true,
      dismissible: true,
      spinner: true,
      to: { name: 'library-import', query: { rootFolder: '7' } },
      testId: 'notification-library-import-scan',
      countsAsUnread: true,
    })
    expect(toMenuItem(job({ kind: 'move', id: 'move-1', progress: 42 }))).toMatchObject({
      spinner: false,
      progress: 42,
      showProgressPercentage: true,
      testId: undefined,
    })
  })

  it('does not count a job whose results the server lost as unread', () => {
    // Stale because the server lost its results (a restart): known when the session comes back,
    // nothing new to tell
    expect(toMenuItem(ended({ stale: true, resultsLost: true })).countsAsUnread).toBe(false)
  })
})

describe('the origin tag of a scan', () => {
  it.each([
    ['a scan this browser started has none', { origin: 'here' as const }, null],
    [
      'a running scan this browser started has none',
      { origin: 'here' as const, status: 'running' as const },
      null,
    ],
    ['a joined scan says Joined', { origin: 'joined' as const }, 'Joined'],
    ['a scan only seen says Another browser', { origin: 'elsewhere' as const }, 'Another browser'],
    [
      'an own scan that waits says Queued',
      { origin: 'here' as const, status: 'waiting' as const },
      'Queued',
    ],
    [
      'an own scan queued on the server says Queued',
      { origin: 'here' as const, status: 'queued' as const },
      'Queued',
    ],
    [
      'a joined scan that is queued keeps its origin',
      { origin: 'joined' as const, status: 'queued' as const },
      'Joined',
    ],
    ['a move has none', { kind: 'move' as const, status: 'queued' as const }, null],
  ])('%s', (_, fields, label) => {
    expect(jobOriginLabel(job(fields))).toBe(label)
  })

  it('goes with the entry in the cog, in its accessible name too', () => {
    expect(toMenuItem(job({ origin: 'joined' }))).toMatchObject({ tag: 'Joined' })
    expect(toMenuItem(job()).tag).toBeUndefined()
  })

  it('is not news again when it goes away: the read key ignores it', () => {
    expect(toMenuItem(job({ origin: 'here', status: 'queued' })).readKey).toBe(
      toMenuItem(job({ origin: 'here', status: 'running' })).readKey,
    )
  })
})

describe('a job another browser started, found when the page opened', () => {
  it('is not counted as unread while it is as it was found, and is once it changed', () => {
    expect(toMenuItem(job({ foundAtOpen: true })).countsAsUnread).toBe(false)
    expect(toMenuItem(job({ foundAtOpen: false })).countsAsUnread).toBe(true)
  })
})

describe('a job waiting for the user in the cog', () => {
  it('counts as unread, and again once it waits after being read while it ran', () => {
    const waiting = toMenuItem(job({ status: 'waiting' }))

    expect(waiting.countsAsUnread).toBe(true)
    expect(waiting.readKey).not.toBe(toMenuItem(job()).readKey)
  })
})

describe('toMenuItem read key', () => {
  // The menu counts an item again when its read key changes: a scan read, then replaced by a newer
  // scan of its folder, is not news again (the newer scan is); nor is its message (its progress, its time)
  it('does not change when the job turns stale, nor when only its message does', () => {
    const current = toMenuItem(ended())
    expect(toMenuItem(ended({ stale: true })).readKey).toBe(current.readKey)
    expect(toMenuItem(ended({ finishedAt: '2026-08-08T11:00:00Z' })).readKey).toBe(current.readKey)
  })
})

describe('toMenuSections', () => {
  it('turns the jobs into one menu section per phase', () => {
    const sections = toMenuSections([
      ended({ id: 'old', stale: true, resultsLost: true }),
      job({ id: 'new' }),
    ])

    expect(sections.map((section) => [section.id, section.label])).toEqual([
      ['in-progress', 'In progress'],
      ['stale', 'Stale'],
    ])
    expect(sections[1]!.items[0]).toMatchObject({ id: 'old', countsAsUnread: false })
  })
})

describe('formatClockTime', () => {
  it('gives the time of a readable timestamp', () => {
    expect(formatClockTime('2026-10-21T10:40:00Z')).toBe(
      new Date('2026-10-21T10:40:00Z').toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    )
  })

  // A saved time another version wrote, or a hand edit: a dash, not "Invalid Date"
  it('gives a dash for an unreadable timestamp', () => {
    expect(formatClockTime('not a time')).toBe('-')
  })
})

describe('jobDuration', () => {
  const now = new Date('2026-08-08T10:40:45Z').getTime()

  it('counts how long a job took, or has been running', () => {
    expect(jobDuration(ended({ finishedAt: '2026-08-08T10:42:05Z' }), now)).toBe('2m 05s')
    expect(jobDuration(job(), now)).toBe('45s')
    expect(
      jobDuration(
        ended({ startedAt: '2026-08-08T08:40:00Z', finishedAt: '2026-08-08T09:42:00Z' }),
        now,
      ),
    ).toBe('1h 02m')
  })

  it('has none without a start, or for a job that ended without a finish time', () => {
    expect(jobDuration(job({ startedAt: undefined }), now)).toBeNull()
    expect(jobDuration(ended(), now)).toBeNull()
  })
})
