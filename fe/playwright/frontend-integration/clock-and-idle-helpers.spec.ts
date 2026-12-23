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
import { expect, test } from '../support/test.js'
import {
  NO_SERVER,
  heldFolderList,
  pauseClock,
  runClockUntil,
  signedIn,
} from './support/library-import-scan-helpers.js'

// The helpers that move the page clock and wait for the test's server
test.describe('the helpers of the specs that move the page clock', () => {
  test.beforeEach(async ({ api }) => {
    await api.stubAccount(signedIn)
  })

  test('runClockUntil gives up after its cap of page time, naming what it waited for', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/jobs')
    await pauseClock(page)

    const failure = runClockUntil(page, NO_SERVER, () => false, 5_000, 'a thing that never comes')

    await expect(failure).rejects.toThrow(/a thing that never comes.*after 24 steps of 5000 ms/)
  })

  test('the server is not idle while a request of the page to it has no answer', async ({
    page,
    api,
  }) => {
    await api.stubJobEventServer()
    await api.gotoSynced(page, '/jobs')
    const answer = heldFolderList()
    await page.route('**/api/v1/job-events/queries', async (route) => {
      await answer.held
      await route.fallback()
    })
    let idle = false
    const sent = page.waitForRequest((request) => request.url().includes('/job-events/queries'))
    void page
      .evaluate(() =>
        fetch('/api/v1/job-events/queries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'list' }),
        }),
      )
      .catch(() => undefined)
    await sent

    void api.jobEvents.idle().then(() => (idle = true))
    await page.waitForTimeout(200)
    expect(idle).toBe(false)

    answer.release()
    await expect.poll(() => idle).toBe(true)
  })
})
