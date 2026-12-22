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
  heldFolderList,
  historyLines,
  incoming,
  incomingBook,
  openHistory,
  openLibraryImport,
  pauseClock,
  PHONE_FOOTER_PADDING,
  scanningWheel,
  scanRunningModal,
  signedIn,
  startScan,
  folderSelect,
  rootFolders,
  runUntil,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

// Library Import scans as tasks of the folder that started them: the running-scan modal, one scan at a time
// (joining a scan already running), results kept to their folder, reload, and the history. Cancel and
// failure, the shared scans, and the cog menu and System > Jobs are in their own specs.

test.describe('Library Import scan tasks (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('the scan running modal reveals how the scan ended, and its buttons wait for it', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await folderSelect(page).selectOption(String(archive.id))
    await page.getByTestId('scan-button').click()
    const modal = scanRunningModal(page)
    await expect(modal.getByTestId('results-reveal-pending-text')).toHaveText('Scanning Incoming…')
    await pauseClock(page)

    scan.finish([incomingBook])
    const line = modal.getByTestId('results-reveal-found')
    await runUntil(page, api.jobEvents, line)

    await expect(modal).toContainText('This scan has ended')
    await expect(line).toHaveText('Found 1 unmatched file')
    await expect(modal.locator('.results-reveal-card').first()).not.toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    )
    // Not usable meanwhile: both buttons disabled, saying why
    for (const name of ['Show its results', 'Close']) {
      const button = modal.getByRole('button', { name, exact: true })
      await expect(button).toBeDisabled()
      // A disabled button takes no focus: the tab stop around it says why
      await expect(button.locator('xpath=..')).toHaveAttribute(
        'title',
        "The scan's results are shown in a moment",
      )
    }

    await page.clock.runFor(500)
    await expect(line).toHaveCount(0)
    await expect(modal.getByRole('button', { name: 'Show its results' })).toBeEnabled()
    await modal.getByRole('button', { name: 'Show its results' }).click()
    await expect(modal).toHaveCount(0)
  })

  // One scan at a time: Scan while one runs says so, starts nothing, and leads to that scan
  test('Scan while a scan runs says so, starts nothing, and leads to that scan', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    // The folder list is not locked while a scan runs, nor is Scan
    await expect(folderSelect(page)).toBeEnabled()
    await folderSelect(page).selectOption(String(archive.id))
    await expect(page.getByTestId('scan-button')).toBeEnabled()
    await page.getByTestId('scan-button').click()
    await expect(scanRunningModal(page)).toContainText('A scan is already running')
    await expect(scanRunningModal(page)).toContainText('Incoming')
    await expect(scanRunningModal(page)).toContainText('/incoming')
    await expect(scanRunningModal(page)).toContainText('Running')

    await scanRunningModal(page).getByRole('button', { name: 'Close', exact: true }).click()
    await expect(scanRunningModal(page)).toHaveCount(0)
    await expect(folderSelect(page)).toHaveValue(String(archive.id))
    expect(api.calls('cancelLibraryImportScan-scan-a')).toHaveLength(0)
    expect(api.calls('startLibraryImportScan-scan-b')).toHaveLength(0)

    await page.getByTestId('scan-button').click()
    await scanRunningModal(page).getByRole('button', { name: 'Follow its results' }).click()
    await expect(scanRunningModal(page)).toHaveCount(0)
    await expect(folderSelect(page)).toHaveValue(String(incoming.id))
    await expect(scanningWheel(page)).toBeVisible()
    expect(api.calls('startLibraryImportScan-scan-b')).toHaveLength(0)
  })

  test('the modal shows the scan as it goes, its end included', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await page.getByTestId('scan-button').click()
    await expect(scanRunningModal(page)).toContainText('Running')

    scan.finish([])

    await api.jobEvents.idle()
    await expect(scanRunningModal(page)).toContainText('Done')
  })

  // On a phone each answer takes the modal's full width (the footer stacks them)
  test("lays the running-scan modal's answers out full width on a phone", async ({ page, api }) => {
    await page.setViewportSize({ width: 375, height: 740 })
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await page.getByTestId('scan-button').click()

    const footer = await scanRunningModal(page).locator('.modal-footer').boundingBox()
    for (const name of ['Close', 'Follow its results']) {
      const answer = await scanRunningModal(page)
        .getByRole('button', { name, exact: true })
        .boundingBox()
      // The footer's padding on each side, nothing more
      expect(footer!.width - answer!.width).toBeLessThanOrEqual(PHONE_FOOTER_PADDING * 2)
    }
  })

  test("a scan's results go to its folder while another folder is shown", async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    await folderSelect(page).selectOption(String(archive.id))
    await expect(page.getByTestId('results-header')).toContainText('Results for Archive')

    // The server keeps the results of the folder it scanned
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingAfterScan')
    scan.finish([incomingBook])
    await openHistory(page)
    await api.jobEvents.idle()
    await expect(historyLines(page).first()).toContainText('1 unmatched book')
    await expect(page.getByTestId('results-header')).toContainText('Results for Archive')
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toHaveCount(0)

    // The history line leads to the folder of its results
    await expect(historyLines(page).first().getByTestId('job-phase')).toHaveText('Finished')
    await historyLines(page).first().getByTestId('scan-history-link').click()
    await expect(page.getByTestId('results-header')).toContainText('Results for Incoming')
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await expect(page).toHaveURL(/[?&]rootFolder=1\b/)
    await expect(folderSelect(page)).toHaveValue(String(incoming.id))

    // A newer scan of the folder started: the server replaced the older one at that start, and the
    // page, asking about it, shows it stale at once, with no link left to its results
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await startScan(page, api, 'scan-a2')
    await expect(historyLines(page).nth(0).getByTestId('job-phase')).toHaveText('In progress')
    await api.jobEvents.idle()
    await expect(historyLines(page).nth(1).getByTestId('job-phase')).toHaveText('Stale')
    await expect(historyLines(page).nth(1).getByTestId('scan-history-link')).toHaveCount(0)
  })

  test('a running scan comes back after a reload and is followed to its end', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await expect(scanningWheel(page)).toBeVisible()

    await page.reload()
    await expect(scanningWheel(page)).toBeVisible()
    await expect(cancelScanButton(page)).toBeEnabled()
    expect(api.calls('startLibraryImportScan-scan-a')).toHaveLength(1)

    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingAfterScan')
    scan.finish([incomingBook])
    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await expect(cancelScanButton(page)).toBeDisabled()
  })

  // The server names a scan's folder by path: the scans are listed once the folder list has arrived, so
  // the history never says "a removed folder" for a folder that is only still loading
  test("the history does not name a folder it doesn't know yet while the folder list loads", async ({
    page,
    api,
  }) => {
    // Signed in: the app restores the scans before the page has its folder list
    await api.stubAccount(signedIn)
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    const folderList = heldFolderList()
    await api.stubRootFolders(rootFolders, folderList.held)
    await page.reload()
    await page.getByTestId('scan-history-toggle').click()
    await expect(page.getByText('a removed folder')).toHaveCount(0)
    await expect(historyLines(page)).toHaveCount(0)

    folderList.release()
    await api.jobEvents.idle()
    await expect(historyLines(page).first()).toContainText('Incoming')
  })

  test("a job's link followed while the page loads shows that folder", async ({ page, api }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api, archive.id)
    await startScan(page, api, 'scan-b')
    scan.finish([])
    await api.jobEvents.idle()
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()

    // Back on another folder, and the scan's link followed before the folder list has arrived
    const folderList = heldFolderList()
    await api.stubRootFolders(rootFolders, folderList.held)
    // Not gotoSynced: the scans are listed once the held folder list arrives
    await page.goto(`/library-import?rootFolder=${incoming.id}`)
    await cogButton(page).click()
    await page.getByTestId('notification-library-import-scan').getByRole('link').click()
    folderList.release()

    await api.jobEvents.idle()
    await expect(folderSelect(page)).toHaveValue(String(archive.id))
    await expect(page).toHaveURL(/[?&]rootFolder=2\b/)
    await expect(page.getByTestId('requested-folder-missing')).toHaveCount(0)
    await expect(page.getByTestId('results-header')).toContainText('Results for Archive')
  })

  // The address asks for a scan: the folder is scanned, not loaded first (its saved results would
  // be shown, then replaced), even once the scan request is taken out of the address
  test('a scan the address asks for loads nothing of the folder before its results', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await api.gotoSynced(page, `/library-import?rootFolder=${incoming.id}&scan=1`)
    await api.wait('startLibraryImportScan-scan-a')
    await expect(page).not.toHaveURL(/scan=1/)
    await expect(folderSelect(page)).toHaveValue(String(incoming.id))
    scan.finish([incomingBook])
    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()

    expect(api.calls('savedIncoming')).toHaveLength(0)
  })

  test('Settings > Scan for unmatched files says a scan is already running', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await expect(scanningWheel(page)).toBeVisible()

    await page.goto('/settings#rootfolders')
    await page
      .locator('.folder-card', { hasText: 'Archive' })
      .locator('[data-cy="scan-unmatched"]')
      .click()

    await expect(page).toHaveURL(/\/library-import/)
    await expect(scanRunningModal(page)).toContainText('A scan is already running')
    await expect(scanRunningModal(page)).toContainText('Incoming')
    await expect(folderSelect(page)).toHaveValue(String(archive.id))
    expect(api.calls('startLibraryImportScan-scan-a')).toHaveLength(1)
  })
})
