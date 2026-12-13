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
import type { Page } from '@playwright/test'
import { expect, test } from '../support/test.js'
import {
  archive,
  cancelScanButton,
  cogButton,
  heldFolderList,
  historyLines,
  incoming,
  incomingBook,
  jobEnd,
  openHistory,
  openLibraryImport,
  pauseClock,
  PHONE_FOOTER_PADDING,
  SCAN_ROUND_MS,
  scanError,
  scanningWheel,
  scanRunningModal,
  setTabHidden,
  SCAN_POLL_MS,
  signedIn,
  startScan,
  stubScanFolders,
  toast,
  waitForScanStatus,
  waitingModal,
  folderSelect,
  rootFolders,
  joinScanElsewhere,
} from './support/library-import-scan-helpers.js'

// Library Import scans as tasks of the folder that started them: Cancel Scan, one scan at a time
// (joining a scan already running), a failed or canceled scan's reason, the scan history, results kept
// to their folder, several tabs, reload, the cog menu and System > Jobs.

test.describe('Library Import scan tasks (API-stubbed)', () => {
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

    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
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
    await page.clock.runFor(SCAN_POLL_MS)
    const error = page.getByTestId('scan-error')
    await expect(error).toContainText('Folder became unavailable', jobEnd)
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
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
    const savedLoadsBeforeSecondStart = api.calls('savedIncoming').length

    const second = await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await startScan(page, api, 'scan-a2')
    // Asked at the start, not at the next page: the older scan is stale here already
    await openHistory(page)
    await expect(historyLines(page).nth(1).getByTestId('job-phase')).toHaveText('Stale', jobEnd)
    // "Scanning…" shows in place of the rows, which stay: the dropped saved results are not fetched
    await expect(scanningWheel(page)).toBeVisible()
    expect(api.calls('savedIncoming')).toHaveLength(savedLoadsBeforeSecondStart)
    second.fail('The unmatched scan failed.', 'folder-unavailable')
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.getByTestId('scan-error')).toContainText('Folder became unavailable', jobEnd)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toHaveCount(0)

    await page.goto('/jobs')
    const rows = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(rows.getByTestId('job-phase')).toHaveText(['Failed', 'Stale'])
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
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(scanError(page)).toContainText('Folder became unavailable', jobEnd)
    // Showing the folder again loads its saved results, warnings included
    await folderSelect(page).selectOption(String(archive.id))
    await folderSelect(page).selectOption(String(incoming.id))
    await expect.poll(() => api.calls('savedWithWarnings').length).toBe(2)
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
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(scanError(page)).toContainText('Folder became unavailable', jobEnd)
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

  // Another browser is scanning the folder: a Scan joins that scan, which is followed at once and
  // ends as it ends (nothing to decide)
  test.describe('a Scan of a folder another browser is scanning', () => {
    const cancelJoinedModal = (page: Page) => page.getByTestId('cancel-joined-modal')

    test('follows it at once, says whose scan it follows in its wheel, and shows its results at its end', async ({
      page,
      api,
    }) => {
      await page.clock.install()
      const scan = await joinScanElsewhere(page, api)

      await expect(waitingModal(page)).toHaveCount(0)
      await expect(scanRunningModal(page)).toHaveCount(0)
      await expect(cancelScanButton(page)).toBeEnabled()
      await expect(page.getByTestId('results-reveal-pending-text')).toHaveText(
        'Following the scan another browser started on Incoming…',
      )
      // Out of the keyboard's reach under the wheel, back once the results are shown
      await expect(page.getByTestId('results-reveal-content')).toHaveAttribute('inert', '')
      await expect(toast(page)).toHaveCount(0)
      scan.finish([incomingBook])
      await page.clock.runFor(SCAN_POLL_MS)

      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
      await expect(page.getByTestId('results-reveal-content')).not.toHaveAttribute('inert')
      // Nothing was settled by the page, and its own scan was never started
      expect(api.calls('startLibraryImportScan-elsewhere')).toHaveLength(1)
    })

    test('says it was canceled from another browser when that browser cancels it', async ({
      page,
      api,
    }) => {
      await page.clock.install()
      const scan = await joinScanElsewhere(page, api)

      scan.cancel()
      await page.clock.runFor(SCAN_POLL_MS)

      await expect(scanError(page)).toContainText('Scan canceled from another browser', jobEnd)
      await expect(page.getByTestId('results-header')).toContainText('Scan canceled')
      // Taken as it ended: the page starts no scan of its own
      expect(api.calls('startLibraryImportScan-elsewhere')).toHaveLength(1)
    })

    test('says on the Jobs page that the scan was joined', async ({ page, api }) => {
      await joinScanElsewhere(page, api)
      const jobsTab = await page.context().newPage()
      await jobsTab.goto('/jobs')

      const row = jobsTab.getByTestId('job-row')
      await expect(row.getByTestId('origin-tag')).toHaveText('Joined')
      await expect(row).toContainText('Started by another browser; your Scan joined it')
      await expect(row.getByTestId('job-cancel')).toHaveAccessibleName(
        'Cancel Scanning Incoming for unmatched files, joined',
      )
    })

    // The Jobs page asks too
    test('asks before canceling it from the Jobs page', async ({ page, api }) => {
      await joinScanElsewhere(page, api)
      const jobsTab = await page.context().newPage()
      await jobsTab.goto('/jobs')

      await jobsTab.getByTestId('job-cancel').click()
      await expect(cancelJoinedModal(jobsTab)).toContainText('started from another browser')
      await cancelJoinedModal(jobsTab).getByRole('button', { name: 'Cancel the scan' }).click()

      await api.wait('cancelLibraryImportScan-elsewhere')
    })

    // Canceling it stops it for the browser that started it too: asked first
    test('asks before canceling it', async ({ page, api }) => {
      await joinScanElsewhere(page, api)

      await cancelScanButton(page).click()
      await expect(cancelJoinedModal(page)).toContainText('started from another browser')
      await cancelJoinedModal(page).getByRole('button', { name: 'Close', exact: true }).click()
      await expect(cancelJoinedModal(page)).toHaveCount(0)
      expect(api.calls('cancelLibraryImportScan-elsewhere')).toHaveLength(0)

      await cancelScanButton(page).click()
      await cancelJoinedModal(page).getByRole('button', { name: 'Cancel the scan' }).click()
      await api.wait('cancelLibraryImportScan-elsewhere')
      await expect(scanError(page)).toContainText('You canceled this scan')
    })
  })

  // Every tab of the browser shares the scans: a scan started in one tab is followed in the others,
  // which never start a second scan of its folder
  test.describe('shared by every tab of the browser', () => {
    test('a tab follows the scan another tab started, and sends no start of its own', async ({
      page,
      api,
    }) => {
      // The context's clock: it moves the polls of both tabs
      await page.context().clock.install()
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
      await openLibraryImport(page, api)
      await startScan(page, api, 'scan-a')

      const secondTab = await page.context().newPage()
      await secondTab.goto(`/library-import?rootFolder=${incoming.id}`)
      await expect(folderSelect(secondTab)).toHaveValue(String(incoming.id))
      await expect(scanningWheel(secondTab)).toBeVisible()
      await expect(cancelScanButton(secondTab)).toBeEnabled()

      // Scan there says a scan is already running, as for a scan of this tab, and starts nothing
      await secondTab.getByTestId('scan-button').click()
      await scanRunningModal(secondTab).getByRole('button', { name: 'Close', exact: true }).click()
      expect(api.calls('startLibraryImportScan-scan-a')).toHaveLength(1)

      // The server's saved results of a folder are those of its last completed scan
      await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingScanned')
      scan.finish([incomingBook])
      await page.context().clock.runFor(SCAN_POLL_MS)
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
      await expect(secondTab.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
      await openHistory(secondTab)
      await expect(historyLines(secondTab)).toHaveCount(1)
      await expect(historyLines(secondTab).first()).toContainText('Finished')
    })

    test('Clear stale in one tab clears the history of the others', async ({ page, api }) => {
      await page.context().clock.install()
      for (const [name, items] of [
        ['scan-a', []],
        ['scan-a2', [incomingBook]],
      ] as const) {
        const scan = await api.stubLibraryImportScanJob(incoming.id, name)
        if (name === 'scan-a') await openLibraryImport(page, api)
        await startScan(page, api, name)
        scan.finish([...items])
        await page.context().clock.runFor(SCAN_POLL_MS)
        await waitForScanStatus(page, 'done', jobEnd)
      }
      // The server replaced the older scan when the newer one started
      await openHistory(page)
      await expect(historyLines(page)).toHaveCount(2)

      const jobsTab = await page.context().newPage()
      await jobsTab.goto('/jobs')
      await jobsTab.getByTestId('jobs-clear-stale').click()
      await expect(jobsTab.getByTestId('job-row')).toHaveCount(1)

      await expect(historyLines(page)).toHaveCount(1)
    })

    // The browser restarted: no page left open, the scans come back with the next one
    test('keeps the scans across a browser restart', async ({ page, api }) => {
      await page.clock.install()
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
      await openLibraryImport(page, api)
      await startScan(page, api, 'scan-a')
      scan.finish([incomingBook])
      await page.clock.runFor(SCAN_POLL_MS)
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
      const context = page.context()
      await page.close()

      const reopened = await context.newPage()
      await reopened.goto(`/library-import?rootFolder=${incoming.id}`)
      await openHistory(reopened)
      await expect(historyLines(reopened)).toHaveCount(1)
      await expect(historyLines(reopened).first()).toContainText('Incoming')
    })
  })

  // The scan ends while the modal is open: its details wait under the wheel, then the reveal says how
  // it ended as the modal turns into "This scan has ended"; its buttons wait for the reveal's end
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
    await page.clock.runFor(SCAN_POLL_MS)

    await expect(modal).toContainText('This scan has ended')
    const line = modal.getByTestId('results-reveal-found')
    await expect(line).toHaveText('Found 1 unmatched file')
    await expect(modal.locator('.results-reveal-card').first()).not.toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    )
    // Not usable meanwhile
    await modal.getByRole('button', { name: 'Show its results' }).click()
    await expect(modal).toBeVisible()

    await page.clock.runFor(500)
    await expect(line).toHaveCount(0)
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
    await page.clock.runFor(SCAN_POLL_MS)

    await expect(scanRunningModal(page)).toContainText('Done', jobEnd)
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
    await page.clock.runFor(SCAN_POLL_MS)
    await openHistory(page)
    await expect(historyLines(page).first()).toContainText('1 unmatched book', jobEnd)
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
    await expect(historyLines(page).nth(1).getByTestId('job-phase')).toHaveText('Stale', jobEnd)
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
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
    await expect(cancelScanButton(page)).toBeDisabled()
  })

  test("the history names the scan's folder while the folder list loads", async ({ page, api }) => {
    // Signed in: the app restores the scan before the page has its folder list
    await api.stubAccount(signedIn)
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    const folderList = heldFolderList()
    const answeredFolderLists = () =>
      api.calls('getRootFolders').filter((call) => call.response).length
    const answeredBeforeReload = answeredFolderLists()
    await api.stubRootFolders(rootFolders, folderList.held)
    await page.reload()
    await page.getByTestId('scan-history-toggle').click()
    await expect(historyLines(page).first()).toContainText('Incoming')
    await expect(historyLines(page).first()).not.toContainText('a removed folder')
    // Checked while the list was still held
    expect(answeredFolderLists()).toBe(answeredBeforeReload)
    folderList.release()
  })

  test("a job's link followed while the page loads shows that folder", async ({ page, api }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api, archive.id)
    await startScan(page, api, 'scan-b')
    scan.finish([])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible(
      jobEnd,
    )

    // Back on another folder, and the scan's link followed before the folder list has arrived
    const folderList = heldFolderList()
    await api.stubRootFolders(rootFolders, folderList.held)
    await page.goto(`/library-import?rootFolder=${incoming.id}`)
    await cogButton(page).click()
    await page.getByTestId('notification-library-import-scan').getByRole('link').click()
    folderList.release()

    await expect(folderSelect(page)).toHaveValue(String(archive.id), jobEnd)
    await expect(page).toHaveURL(/[?&]rootFolder=2\b/)
    await expect(page.getByTestId('requested-folder-missing')).toHaveCount(0)
    await expect(page.getByTestId('results-header')).toContainText('Results for Archive')
  })

  test('the cog menu and System > Jobs list the scan and lead back to its results', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    await cogButton(page).click()
    await expect(page.getByTestId('notification-library-import-scan')).toContainText('Incoming')

    await page.goto('/jobs')
    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(row).toHaveCount(1)
    const action = row.getByTestId('job-action')
    await expect(action).toHaveAccessibleName('See job results')
    await expect(action).toBeEnabled()

    await action.click()
    await expect(page).toHaveURL(/\/library-import\?rootFolder=1\b/)
    await expect(page.getByTestId('results-header')).toContainText('Results for Incoming')
  })

  test('a scan whose results the server lost (a restart) is stale on the Jobs page', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    scan.forget()
    await page.goto('/jobs')

    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    const action = row.getByTestId('job-action')
    await expect(action).toHaveAccessibleName('See job results')
    await expect(action).toBeDisabled()
    await expect(row.locator('.job-action-wrap')).toHaveAttribute(
      'title',
      /no longer has the results of this scan/,
    )

    // Stale because of the restart: listed under Stale, not counted on the cog
    const cog = page.getByTestId('jobs-menu')
    await expect(cog.locator('.notification-badge')).toHaveCount(0)
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Stale'])
  })

  test('a scan whose results expire while the page is open turns stale at the next round, when the server says Expired', async ({
    page,
    api,
  }) => {
    // The page's clock, moved by the test, so the round comes without waiting for it
    await page.clock.install()
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    const cog = page.getByTestId('jobs-menu')
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Finished'])
    // The server sends no event here: the page finds out at its next round
    const askedBefore = api.calls('getLibraryImportScanStatus-scan-a').length
    scan.expire()
    await page.clock.runFor(SCAN_ROUND_MS)
    await expect(cog.locator('.notification-section-header')).toHaveText(['Stale'])

    // Stale from the server's answer, and the rows found stay
    expect(api.calls('getLibraryImportScanStatus-scan-a').length).toBeGreaterThan(askedBefore)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
  })

  // Only stale scans can be cleared, all of them whatever the filter shows: a folder's latest scan
  // stays, so the results a folder shows always have their scan in the history
  test('Clear stale erases every stale scan, and keeps the latest scan of each folder', async ({
    page,
    api,
  }) => {
    // The page clock: each scan's end is seen at the next status poll, without waiting for it
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    // The first scan of each folder: the server replaces it when the second one starts
    for (const [folder, name, items] of [
      [incoming, 'scan-a', []],
      [incoming, 'scan-a2', [incomingBook]],
      [archive, 'scan-b', []],
      [archive, 'scan-b2', []],
    ] as const) {
      const scan = await api.stubLibraryImportScanJob(folder.id, name)
      if (name === 'scan-a') await openLibraryImport(page, api)
      if (name === 'scan-b') await folderSelect(page).selectOption(String(archive.id))
      // The last scan ends while nobody sees the results area: it counts on the cog
      if (name === 'scan-b2') await setTabHidden(page, true)
      await startScan(page, api, name)
      scan.finish([...items])
      await page.clock.runFor(SCAN_POLL_MS)
      await waitForScanStatus(page, 'done', jobEnd)
    }
    // The server's saved results of a folder are those of its last completed scan
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingScanned')
    await expect(cogButton(page).locator('.notification-badge')).toBeVisible()

    await page.goto('/jobs')
    // Seen here, the cog's jobs are read
    await expect(cogButton(page).locator('.notification-badge')).toHaveCount(0)
    const rows = page.getByTestId('job-row')
    await expect(rows).toHaveCount(4)
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (2)', 'Stale (2)'])
    await expect(rows.getByTestId('job-dismiss')).toHaveCount(2)
    // The filter shows Incoming's scans only: Archive's stale scan is cleared too
    await page.getByLabel('Filter jobs').fill('Incoming')
    await page.getByTestId('jobs-clear-stale').click()
    await page.getByLabel('Filter jobs').fill('')
    await expect(rows).toHaveCount(2)
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (2)'])
    await expect(rows.getByTestId('job-dismiss')).toHaveCount(0)
    await expect(page.getByTestId('jobs-clear-stale')).toBeDisabled()

    await page.goto(`/library-import?rootFolder=${incoming.id}`)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await openHistory(page)
    await expect(historyLines(page)).toHaveCount(2)
    await expect(historyLines(page).getByTestId('job-phase')).toHaveText(['Finished', 'Finished'])
  })

  // The server says it: a newer scan of the folder started, so it no longer holds the older one
  test('a newer scan of the same folder makes the older one stale on the Jobs page', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    first.finish([])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible(
      jobEnd,
    )
    // The latest stub answers first: the second click starts the second job
    const second = await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await startScan(page, api, 'scan-a2')
    second.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await waitForScanStatus(page, 'done', jobEnd)

    // Asked about when the Jobs page opens
    await page.goto('/jobs')
    const cog = page.getByTestId('jobs-menu')
    // Seen on the Jobs page: read
    await expect(cog.locator('.notification-badge')).toHaveCount(0)
    const rows = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(rows).toHaveCount(2)
    await expect(rows.getByTestId('job-phase')).toHaveText(['Finished', 'Stale'])
    const seeResults = rows.getByRole('button', { name: 'See job results' })
    await expect(seeResults.first()).toBeEnabled()
    const stale = seeResults.last()
    await expect(stale).toBeDisabled()
    // The tooltip is on the button's wrapper: a disabled button shows none in every browser
    await expect(rows.locator('.job-action-wrap').last()).toHaveAttribute(
      'title',
      /replaced by a more recent scan of the same folder/,
    )

    // The page separates the phases
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (1)', 'Stale (1)'])

    // The cog lists the stale scan under its own header
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Finished', 'Stale'])
  })

  // One new scan is one notification: the older scan of the folder turning stale is not news again
  test('a newer scan of the folder counts once on the cog, though it makes the older one stale', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    first.finish([])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible(
      jobEnd,
    )
    // The user reads the cog: the first scan is read
    await cogButton(page).click()
    await expect(cogButton(page)).toHaveAccessibleName('Jobs')
    await cogButton(page).click()

    const second = await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    // The new scan runs while nobody sees the results area, else it is read as it changes
    await setTabHidden(page, true)
    await startScan(page, api, 'scan-a2')
    second.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await waitForScanStatus(page, 'done', jobEnd)

    // The older scan is stale (asked about at the start), and only the new scan is unread
    await expect(cogButton(page)).toHaveAccessibleName('Jobs, 1 unread', jobEnd)
  })

  // The address asks for a scan: the folder is scanned, not loaded first (its saved results would
  // be shown, then replaced), even once the scan request is taken out of the address
  test('a scan the address asks for loads nothing of the folder before its results', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await page.goto(`/library-import?rootFolder=${incoming.id}&scan=1`)
    await api.wait('startLibraryImportScan-scan-a')
    await expect(page).not.toHaveURL(/scan=1/)
    await expect(folderSelect(page)).toHaveValue(String(incoming.id))
    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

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

  test('the Jobs and notification menus stay on screen on a narrow phone', async ({
    page,
    api,
  }) => {
    await api.stubAccount(signedIn)
    await page.setViewportSize({ width: 360, height: 740 })
    await openLibraryImport(page, api)

    for (const [testId, name] of [
      ['jobs-menu', 'Jobs'],
      ['notifications-menu', 'Notifications'],
    ]) {
      const menu = page.getByTestId(testId)
      const button = menu.getByRole('button', { name, exact: true })
      await button.click()
      const box = await menu.locator('.notification-dropdown').boundingBox()
      expect(box, `${name} menu`).not.toBeNull()
      expect(box!.x, `${name} menu's left edge`).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width, `${name} menu's right edge`).toBeLessThanOrEqual(360)
      await button.click()
    }
  })
})
