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
import { expect, type Locator, type Page } from '@playwright/test'
import type { ApiStubs } from '../../support/api-stubs.js'
import { incoming } from './library-import-scan-helpers.js'

// How long a row's room takes to open on the Jobs page
export const SLOT_MS = 200
// How many jobs make the table longer than its fixed height
export const MANY_JOBS = 12

// Jobs the server lists (started by another browser): no scan to run, so a test makes many in no time
export async function serverJobs(api: ApiStubs, finished: number, running: number, firstIndex = 0) {
  for (let index = 0; index < finished + running; index++) {
    const scan = await api.stubLibraryImportScanJob(incoming.id, `listed-${firstIndex + index}`, {
      startedElsewhere: true,
    })
    if (index < finished) scan.finish([])
  }
}

// Runs the paused page clock in small steps until the locator shows, then stops: a step (100 ms) is
// shorter than a room (200 ms) and than the reveal's hold (500 ms), so what shows is asserted within
// one step of showing, whatever the speed of the machine. The server's answers arrive in real time
// between steps; the page's timers move only here. It fails if nothing shows in 100 s of page time.
export async function runUntil(page: Page, locator: Locator) {
  const STEP_MS = 100
  const MAX_STEPS = 1000
  for (let step = 0; step < MAX_STEPS && (await locator.count()) === 0; step++)
    await page.clock.runFor(STEP_MS)
  await expect(locator.first(), 'nothing showed while the page clock ran').toBeAttached({
    timeout: 1_000,
  })
}
