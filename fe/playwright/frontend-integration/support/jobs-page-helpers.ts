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
import type { Locator, Page } from '@playwright/test'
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

// The page asks the server again every 30 s and a room lasts 200 ms: the clock runs in small steps
// until the locator shows
export async function runUntil(page: Page, locator: Locator) {
  // The page asks the server again every few seconds: the clock runs in small steps (a slot lasts 200 ms, the poll every 30 s) until the job shows
  for (let step = 0; step < 320 && (await locator.count()) === 0; step++)
    await page.clock.runFor(100)
}
