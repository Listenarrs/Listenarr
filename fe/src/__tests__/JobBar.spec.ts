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
// solid bar)
const CASES: Array<[string, Partial<JobEntry>, string, boolean, number | null]> = [
  ['queued', { status: 'queued' }, 'waiting', true, null],
  ['waiting for the user', { status: 'waiting' }, 'waiting', true, null],
  ['a running scan', {}, 'progress', true, null],
  ['done', { status: 'done', ...ended }, 'success', false, 100],
  ['failed', { status: 'failed', ...ended }, 'error', false, 100],
  ['canceled', { status: 'canceled', ...ended }, 'warning', false, 100],
  ['stale', { status: 'done', stale: true, ...ended }, 'idle', false, 100],
]

describe('JobBar', () => {
  it.each(CASES)('draws %s', (_name, overrides, tone, breathing, fill) => {
    const wrapper = mount(JobBar, { props: { job: job(overrides) } })

    // Never a progress bar that has no progress
    expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
    const statusBar = wrapper.get('.status-bar')
    expect(statusBar.attributes('data-tone')).toBe(tone)
    expect(statusBar.attributes('data-breathing') === 'true').toBe(breathing)
    const fillElement = wrapper.find('.status-bar-fill')
    expect(fillElement.exists()).toBe(fill !== null)
    expect(fillElement.exists() ? (fillElement.element as HTMLElement).style.width : null).toBe(
      fill === null ? null : `${fill}%`,
    )
  })

  // A bar is a picture: the state is said in words beside it (the row, the phase tag), so a bar is never
  // read, measured or not
  it.each(CASES)('hides the bar of %s from assistive technology', (_name, overrides) => {
    const bar = mount(JobBar, { props: { job: job(overrides) } }).get('[data-testid="job-bar"]')

    expect(bar.attributes('aria-hidden')).toBe('true')
    expect(bar.attributes('role')).toBeUndefined()
    expect(bar.attributes('aria-label')).toBeUndefined()
  })

  it('gives a scan no value to assistive technology (it has none to give)', () => {
    const scan = mount(JobBar, { props: { job: job() } })

    for (const name of ['aria-valuenow', 'aria-valuemin', 'aria-valuemax', 'aria-valuetext'])
      expect(scan.get('[data-testid="job-bar"]').attributes(name)).toBeUndefined()
  })
})
