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
  archive,
  cancelScanButton,
  cogButton,
  folderSelect,
  historyLines,
  incoming,
  incomingBook,
  openHistory,
  openLibraryImport,
  scanningWheel,
  scanRunningModal,
  startScan,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

// The server lists every job it holds: a browser that never started a scan shows the ones other
// browsers started, follows them to their end, and still scans on its own. The page's clock moves
// the page's timers.
test.describe('Library Import scans of other browsers, from the server (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('a fresh browser lists the finished scan of another one, in the history and on the Jobs page', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    scan.finish([incomingBook])

    await openLibraryImport(page, api)

    await openHistory(page)
    await expect(historyLines(page)).toHaveCount(1)
    await expect(historyLines(page).first()).toContainText('Incoming')
    await api.gotoSynced(page, '/jobs')
    await expect(page.getByTestId('job-row')).toContainText('Scan of Incoming finished')
    await expect(page.getByTestId('job-row')).toContainText('1 unmatched book')
    await expect(page.getByTestId('job-action')).toHaveAccessibleName('See job results')
    // Found when the page opened: not news for the cog
    await expect(cogButton(page)).toHaveAccessibleName('Jobs')
  })

  test('tags the scan of another browser on the Jobs page, and the cog says it too', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', { startedElsewhere: true })
    await openLibraryImport(page, api)
    await api.jobEvents.idle()
    await expect(scanningWheel(page)).toBeVisible()

    await openHistory(page)
    await expect(historyLines(page).getByTestId('origin-tag')).toHaveText('Another browser')
    await api.gotoSynced(page, '/jobs')
    const row = page.getByTestId('job-row')
    await expect(row.locator('.col-source')).toHaveText('Another browser')
    await expect(row).toContainText('Started by another browser')
    await expect(row).not.toContainText('your Scan joined it')
    await cogButton(page).click()
    await expect(
      page
        .getByTestId('notification-library-import-scan')
        .getByRole('link', { name: 'Scanning Incoming for unmatched files, another browser' }),
    ).toBeVisible()
  })

  test('a scan another browser is running appears as scanning, and its results show when it ends', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })

    await openLibraryImport(page, api)

    await api.jobEvents.idle()
    await expect(scanningWheel(page)).toBeVisible()
    // Its cancel is on the Jobs page, which asks first
    await expect(cancelScanButton(page)).toBeDisabled()
    // The server's saved results of the folder are those of its last completed scan, which the page
    // loads once the user is shown the change
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedFinished')
    scan.finish([incomingBook])

    await expect(scanningWheel(page)).toHaveCount(0)
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
  })

  // The server replaces a folder's ended jobs when any browser starts a scan of it
  test("a scan another browser starts replaces this browser's finished scan of the folder", async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    first.finish([incomingBook])
    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()

    await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', { startedElsewhere: true })
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

    await api.jobEvents.idle()
    await expect(scanningWheel(page)).toBeVisible()
    await openHistory(page)
    await api.jobEvents.idle()
    await expect(historyLines(page).filter({ hasText: 'Stale' })).toHaveCount(1)
  })

  test('does not stop this browser from scanning another folder', async ({ page, api }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', { startedElsewhere: true })
    await api.stubLibraryImportScanJob(archive.id, 'own')
    await openLibraryImport(page, api)
    await api.jobEvents.idle()
    await expect(scanningWheel(page)).toBeVisible()

    await folderSelect(page).selectOption(String(archive.id))
    await page.getByTestId('scan-button').click()

    await api.wait('startLibraryImportScan-own')
    await expect(scanRunningModal(page)).toHaveCount(0)
  })

  test('asks before canceling it from the Jobs page, which stops it for the other browser', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', { startedElsewhere: true })
    await openLibraryImport(page, api)
    await api.jobEvents.idle()
    await expect(scanningWheel(page)).toBeVisible()
    const jobsTab = await page.context().newPage()
    await api.gotoSynced(jobsTab, '/jobs')

    await jobsTab.getByTestId('job-cancel').click()
    const question = jobsTab.getByTestId('cancel-joined-modal')
    await expect(question).toContainText('started from another browser')
    expect(api.calls('cancelLibraryImportScan-elsewhere')).toHaveLength(0)
    await question.getByRole('button', { name: 'Cancel the scan' }).click()

    await api.wait('cancelLibraryImportScan-elsewhere')
    await expect(jobsTab.getByTestId('job-row')).toContainText('canceled')
  })
})
