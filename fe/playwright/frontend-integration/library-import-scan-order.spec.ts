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
  historyLines,
  incoming,
  openHistory,
  openLibraryImport,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

// Two browsers on the same folder. This one's own last scan, from an hour ago, expired with a
// server restart; the other browser scanned the folder since and found nothing. The scans are
// listed newest started first, whichever browser ran them, and the folder reads from the newest.
test.describe('Library Import scans of two browsers on one folder (API-stubbed)', () => {
  test.beforeEach(async ({ api, page }) => {
    await stubScanFolders(api)
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
    // The scan this tab saw end an hour ago, which the server no longer holds: kept in the tab's session
    await page.addInitScript((startedAt) => {
      const key = 'listenarr.libraryImport.seenEndedScans'
      if (sessionStorage.getItem(key)) return
      sessionStorage.setItem(
        key,
        JSON.stringify([
          {
            jobExternalId: 'own-old',
            rootFolderId: 1,
            rootFolderPath: '/incoming',
            status: 'expired',
            startedAt,
            finishedAt: startedAt,
            itemCount: 1,
            warningCount: null,
            error: null,
            errorReason: null,
            replacedBy: null,
            blockedBy: null,
            waitedBehind: null,
            foundAtOpen: false,
            settledAutomatically: false,
            origin: null,
            joinedBy: [],
            acknowledgedBy: null,
            lastChangeBy: null,
            eventId: null,
            lastChangeOwn: false,
            canceling: false,
          },
        ]),
      )
    }, hourAgo)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    scan.finish([])
  })

  test('says all files are in the library, and lists the other browser’s scan first, even after a reload', async ({
    page,
    api,
  }) => {
    await openLibraryImport(page, api)

    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await expect(page.getByTestId('results-gone')).toHaveCount(0)
    await openHistory(page)
    await expect(historyLines(page)).toHaveCount(2)
    await expect(historyLines(page).first()).toContainText('0 unmatched books')
    await expect(historyLines(page).last()).toContainText('Results expired')

    await page.reload()
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await openHistory(page)
    await expect(historyLines(page).first()).toContainText('0 unmatched books')
  })
})
