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
  cogButton,
  incoming,
  incomingBook,
  jobEnd,
  openLibraryImport,
  pauseClock,
  setTabHidden,
  signedIn,
  startScan,
  stubScanFolders,
  waitForScanStatus,
} from './support/library-import-scan-helpers.js'

const SCAN_POLL_MS = 5_000

// What the user watches on the results area is not news in the cog
test.describe('the cog and a scan of the folder shown on Library Import (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('counts nothing of a scan of the folder shown while the tab is visible', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await pauseClock(page)
    await startScan(page, api, 'scan-a')
    await expect(cogButton(page)).toHaveAccessibleName('Jobs')

    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await waitForScanStatus(page, 'done', jobEnd)
    await expect(cogButton(page)).toHaveAccessibleName('Jobs')
  })

  test('counts the scan of a hidden tab, and reads it when the tab is seen again', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await pauseClock(page)
    await setTabHidden(page, true)
    await startScan(page, api, 'scan-a')
    await expect(cogButton(page)).toHaveAccessibleName('Jobs, 1 unread')

    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await waitForScanStatus(page, 'done', jobEnd)
    await expect(cogButton(page)).toHaveAccessibleName('Jobs, 1 unread')

    await setTabHidden(page, false)
    await expect(cogButton(page)).toHaveAccessibleName('Jobs')
  })
})
