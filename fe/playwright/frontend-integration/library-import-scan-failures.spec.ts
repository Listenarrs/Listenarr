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
  heldFolderList,
  historyLines,
  incoming,
  incomingBook,
  openHistory,
  openLibraryImport,
  scanError,
  scanningWheel,
  scanRunningModal,
  signedIn,
  startScan,
  waitForScanStatus,
  folderSelect,
  expectJobBarStates,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

// Cancel Scan on a scan of the folder shown, and what a failed scan shows in place of the results.

test.describe('Library Import scan cancel and failure (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('Cancel Scan is enabled while the folder shown is scanned, and cancels the job', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await expect(cancelScanButton(page)).toBeDisabled()

    await startScan(page, api, 'scan-a')
    await expect(scanningWheel(page)).toBeVisible()
    await expect(cancelScanButton(page)).toBeEnabled()

    // Another folder shown: nothing of its own to cancel, and the button says whose scan runs
    await folderSelect(page).selectOption(String(archive.id))
    await expect(cancelScanButton(page)).toBeDisabled()
    await expect(page.locator('.cancel-scan-wrap')).toHaveAttribute(
      'title',
      'The scan running is of Incoming: show that folder to cancel it',
    )
    await folderSelect(page).selectOption(String(incoming.id))
    await expect(cancelScanButton(page)).toBeEnabled()

    await cancelScanButton(page).click()
    await api.wait('cancelLibraryImportScan-scan-a')
    await expect(cancelScanButton(page)).toBeDisabled()
    // Said like a failure, instead of the previous results
    await expect(scanError(page)).toContainText('Scan canceled')
    await expect(scanError(page)).toContainText('You canceled this scan')
    await openHistory(page)
    await expect(historyLines(page).first()).toContainText('Incoming')
    await expect(historyLines(page).first()).toContainText('Canceled')
  })

  // Scan stays blocked, and Cancel Scan says why it can't be pressed, until the server answers
  test('a cancel the server has not answered blocks Scan, and Cancel Scan says why', async ({
    page,
    api,
  }) => {
    const answer = heldFolderList()
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a', { holdCancelUntil: answer.held })
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    await cancelScanButton(page).click()
    // Its answer is held: the call is seen, not an answer
    await expect.poll(() => api.calls('cancelLibraryImportScan-scan-a').length).toBe(1)

    await expect(cancelScanButton(page)).toBeDisabled()
    // The reason is on the button's wrapper: a disabled button shows no tooltip in every browser
    await expect(page.locator('.cancel-scan-wrap')).toHaveAttribute(
      'title',
      'The cancel is on its way to the server',
    )
    await folderSelect(page).selectOption(String(archive.id))
    await page.getByTestId('scan-button').click()
    await expect(scanRunningModal(page)).toContainText('A scan is already running')
    expect(api.calls('startLibraryImportScan-scan-a')).toHaveLength(1)

    answer.release()
    await waitForScanStatus(page, 'canceled')
  })

  // The server had completed the scan just before the cancel reached it: its results are shown
  test('a cancel that comes too late shows the results of the scan it was sent for', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await expect(cancelScanButton(page)).toBeEnabled()
    scan.finishUnseen([incomingBook])

    await cancelScanButton(page).click()

    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await expect(scanError(page)).toHaveCount(0)
  })

  test("a failed scan shows its reason in place of the folder's results", async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    scan.fail(
      'The unmatched scan failed. Review the server logs for details.',
      'folder-unavailable',
    )
    const error = page.getByTestId('scan-error')
    await api.jobEvents.idle()
    await expect(error).toContainText('Folder became unavailable')
    await expect(error).toContainText('Check the disk or network mount')
    await expect(page.getByText('No scan results yet')).toHaveCount(0)
    await expect(cancelScanButton(page)).toBeDisabled()
    // The job's status says why it failed, as the server's does: the results are not fetched for it
    expect(api.calls('getLibraryImportScanResults-scan-a')).toHaveLength(0)

    // Another folder shows its own results, and the failure comes back with its folder
    await folderSelect(page).selectOption(String(archive.id))
    await expect(error).toHaveCount(0)
    await folderSelect(page).selectOption(String(incoming.id))
    await expect(error).toContainText('Folder became unavailable')
  })

  // The server replaces a folder's scans when a new one starts and drops their results: the rows shown
  // stay while the new scan runs (Start Matching goes on), the page never fetches the dropped results;
  // if the new scan fails, its failure replaces the rows, and the earlier scan is stale
  test('a scan that fails after a second start of its folder leaves the first one stale', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncoming')
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    first.finish([incomingBook])
    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    const savedLoadsBeforeSecondStart = api.calls('savedIncoming').length

    const second = await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await startScan(page, api, 'scan-a2')
    // Asked at the start, not at the next page: the older scan is stale here already
    await openHistory(page)
    await api.jobEvents.idle()
    await expect(historyLines(page).nth(1).getByTestId('job-phase')).toHaveText('Stale')
    // "Scanning…" shows in place of the rows, which stay: the dropped saved results are not fetched
    await expect(scanningWheel(page)).toBeVisible()
    expect(api.calls('savedIncoming')).toHaveLength(savedLoadsBeforeSecondStart)
    second.fail('The unmatched scan failed.', 'folder-unavailable')
    await api.jobEvents.idle()
    await expect(page.getByTestId('scan-error')).toContainText('Folder became unavailable')
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toHaveCount(0)

    await api.gotoSynced(page, '/jobs')
    const rows = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expectJobBarStates(rows, ['failed', 'stale'])
    const staleLink = rows.getByTestId('job-action').last()
    await expect(staleLink).toBeDisabled()
    await expect(rows.locator('.job-action-wrap').last()).toHaveAttribute(
      'title',
      /replaced by a more recent scan of the same folder/,
    )
  })

  // The folder's saved results carry warnings: they belong to rows the failure panel hides
  test("the warnings of the folder's saved results are not shown over a failed scan", async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedWithWarnings', [
      'Skipped 2 unreadable files',
    ])
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await expect(page.locator('.scan-warning')).toContainText('Skipped 2 unreadable files')
    await startScan(page, api, 'scan-a')

    scan.fail(
      'The unmatched scan failed. Review the server logs for details.',
      'folder-unavailable',
    )
    await api.jobEvents.idle()
    await expect(scanError(page)).toContainText('Folder became unavailable')
    // Showing the folder again loads its saved results, warnings included (counted from the switch: the
    // failed end may have loaded them once more before it, depending on when its event lands)
    await folderSelect(page).selectOption(String(archive.id))
    const loadsBefore = api.calls('savedWithWarnings').length
    await folderSelect(page).selectOption(String(incoming.id))
    await expect.poll(() => api.calls('savedWithWarnings').length).toBeGreaterThan(loadsBefore)
    await expect(scanError(page)).toContainText('Folder became unavailable')
    await expect(page.locator('.scan-warning')).toHaveCount(0)
  })

  // The failure panel is still what the body shows while a new scan runs, greyed out under the wheel:
  // the header and the footer say the same, not what the rows hidden behind it would say
  test('the header and the footer keep following the failure panel while a new scan runs', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncoming')
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await startScan(page, api, 'scan-a')
    first.fail('The unmatched scan failed.', 'folder-unavailable')
    await api.jobEvents.idle()
    await expect(scanError(page)).toContainText('Folder became unavailable')
    const header = page.getByTestId('results-header')
    const importButton = page.locator('.footer-right .btn-primary')
    const startMatching = page.locator('.footer-center button', { hasText: 'Start Matching' })
    await expect(header).toContainText('Scan failed')
    await expect(importButton).toBeDisabled()

    await api.stubLibraryImportScanJob(incoming.id, 'scan-b')
    await startScan(page, api, 'scan-b')

    await expect(scanningWheel(page)).toBeVisible()
    await expect(scanError(page)).toBeVisible()
    await expect(header).toContainText('Scan failed')
    await expect(header).not.toContainText('Last scanned')
    await expect(importButton).toBeDisabled()
    await expect(startMatching).toHaveCount(0)
    await expect(page.locator('.selected-label')).toHaveCount(0)
  })
})
