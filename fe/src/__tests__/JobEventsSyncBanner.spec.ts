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
import JobEventsSyncBanner from '@/components/ui/JobEventsSyncBanner.vue'

const inSync = { outOfSync: false, trying: null }
const gaveUp = { outOfSync: true, trying: null }

function show(status: unknown) {
  return mount(JobEventsSyncBanner, { props: { status: status as never, now: 1_000 } })
}

describe('the message that the jobs could not be synced', () => {
  it('shows nothing while the tab is in sync', () => {
    expect(show(inSync).find('[role="alert"]').exists()).toBe(false)
  })

  it('says it, as an alert, once the tab gave up, with the way out', () => {
    const banner = show(gaveUp)

    const alert = banner.get('[role="alert"]')
    expect(alert.text()).toContain("Couldn't sync jobs with the server.")
    expect(alert.text()).toContain('What you see may be out of date.')
    expect(alert.text()).toContain('Reload the page (F5) if this continues.')
    expect(banner.get('button').text()).toBe('Sync now')
    expect(banner.get('button').attributes('disabled')).toBeUndefined()
  })

  it('asks for a new series of tries when Sync now is pressed', async () => {
    const banner = show(gaveUp)

    await banner.get('button').trigger('click')

    expect(banner.emitted('syncNow')).toHaveLength(1)
  })

  it('disables Sync now while a series runs, and says which try it is on', () => {
    const banner = show({
      outOfSync: true,
      trying: { attempt: 2, of: 5, nextTryAt: 3_000 },
    })

    expect(banner.get('button').attributes('disabled')).toBeDefined()
    expect(banner.get('[data-testid="sync-progress"]').text()).toBe('Trying again (2 of 5)…')
  })

  it('counts down to the next try with a bar that fills over the time left', () => {
    const banner = show({
      outOfSync: true,
      trying: { attempt: 2, of: 5, nextTryAt: 3_500 },
    })

    const bar = banner.get('[data-testid="sync-next-try"]')
    expect(bar.attributes('style')).toContain('animation-duration: 2500ms')
  })

  it('shows no bar while a try is under way', () => {
    const banner = show({
      outOfSync: true,
      trying: { attempt: 3, of: 5, nextTryAt: null },
    })

    expect(banner.find('[data-testid="sync-next-try"]').exists()).toBe(false)
    expect(banner.get('[data-testid="sync-progress"]').text()).toBe('Trying again (3 of 5)…')
  })

  it('is shown while a series runs even if the type has not given up yet', () => {
    const banner = show({ outOfSync: false, trying: { attempt: 1, of: 5, nextTryAt: 2_000 } })

    // Not out of sync yet: the first tries are quiet
    expect(banner.find('[role="alert"]').exists()).toBe(false)
  })
})
