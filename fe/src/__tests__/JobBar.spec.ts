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
import { mount } from '@vue/test-utils'
import JobBar from '@/components/ui/JobBar.vue'
import type { JobEntry } from '@/stores/jobs'

function job(overrides: Partial<JobEntry> = {}): JobEntry {
  return {
    id: 'library-import-scan-1',
    kind: 'library-import-scan',
    title: 'Scan of Audiobooks A',
    description: 'Scan root dir: /media/audiobooks',
    message: 'Library Import',
    status: 'running',
    active: true,
    cancelable: true,
    stale: false,
    icon: 'ph ph-folder-open',
    ...overrides,
  }
}

const ended = { active: false, cancelable: false }

// What each state of a job draws: the tone, whether it breathes, how far it is filled (none: a
// solid bar) and the state its accessible name gives
const CASES: Array<[string, Partial<JobEntry>, string, boolean, number | null, string]> = [
  ['queued', { status: 'queued' }, 'waiting', true, null, 'waiting'],
  ['waiting for the user', { status: 'waiting' }, 'waiting', true, null, 'waiting'],
  ['a running scan', {}, 'progress', true, null, 'running'],
  ['a running move', { kind: 'move', progress: 42 }, 'progress', true, 42, 'running'],
  ['done', { status: 'done', ...ended }, 'success', false, 100, 'done'],
  ['failed', { status: 'failed', ...ended }, 'error', false, 100, 'failed'],
  ['canceled', { status: 'canceled', ...ended }, 'warning', false, 100, 'canceled'],
  ['stale', { status: 'done', stale: true, ...ended }, 'idle', false, 100, 'stale'],
]

describe('JobBar', () => {
  it.each(CASES)('draws %s', (_name, overrides, tone, breathing, fill, state) => {
    const wrapper = mount(JobBar, { props: { job: job(overrides) } })

    const bar = wrapper.get('[role="progressbar"]')
    expect(bar.attributes('aria-label')).toBe(`Scan of Audiobooks A: ${state}`)
    const statusBar = wrapper.get('.status-bar')
    expect(statusBar.attributes('data-tone')).toBe(tone)
    expect(statusBar.attributes('data-breathing') === 'true').toBe(breathing)
    const fillElement = wrapper.find('.status-bar-fill')
    expect(fillElement.exists()).toBe(fill !== null)
    expect(fillElement.exists() ? (fillElement.element as HTMLElement).style.width : null).toBe(
      fill === null ? null : `${fill}%`,
    )
  })

  it('gives a move its percent to assistive technology, and a scan none (it has none to give)', () => {
    const move = mount(JobBar, { props: { job: job({ kind: 'move', progress: 42 }) } })
    const scan = mount(JobBar, { props: { job: job() } })

    expect(move.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('42')
    expect(scan.get('[role="progressbar"]').attributes('aria-valuenow')).toBeUndefined()
  })
})
