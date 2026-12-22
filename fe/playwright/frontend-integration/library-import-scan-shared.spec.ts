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
  cancelScanButton,
  historyLines,
  incoming,
  incomingBook,
  openHistory,
  openLibraryImport,
  scanError,
  scanningWheel,
  scanRunningModal,
  startScan,
  toast,
  waitForScanStatus,
  waitingModal,
  folderSelect,
  joinScanElsewhere,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

// A scan another browser is scanning is joined; the tabs of one browser share their scans.

test.describe('Library Import scans shared with other browsers and tabs (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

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

      await api.jobEvents.idle()
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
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

      await api.jobEvents.idle()
      await expect(scanError(page)).toContainText('Scan canceled from another browser')
      await expect(page.getByTestId('results-header')).toContainText('Scan canceled')
      // Taken as it ended: the page starts no scan of its own
      expect(api.calls('startLibraryImportScan-elsewhere')).toHaveLength(1)
    })

    test('says on the Jobs page that the scan was joined', async ({ page, api }) => {
      await joinScanElsewhere(page, api)
      const jobsTab = await page.context().newPage()
      await api.gotoSynced(jobsTab, '/jobs')

      const row = jobsTab.getByTestId('job-row')
      await expect(row.locator('.col-source')).toHaveText('Joined')
      await expect(row).toContainText('Started by another browser; your Scan joined it')
      await expect(row.getByTestId('job-cancel')).toHaveAccessibleName(
        'Cancel Scanning Incoming for unmatched files',
      )
    })

    // The Jobs page asks too
    test('asks before canceling it from the Jobs page', async ({ page, api }) => {
      await joinScanElsewhere(page, api)
      const jobsTab = await page.context().newPage()
      await api.gotoSynced(jobsTab, '/jobs')

      await jobsTab.getByTestId('job-cancel').click()
      await expect(cancelJoinedModal(jobsTab)).toContainText('started from another browser')
      await cancelJoinedModal(jobsTab).getByRole('button', { name: 'Cancel the scan' }).click()

      await api.wait('cancelLibraryImportScan-elsewhere')
    })

    // The other browser's scan starts while this page is open (its event reaches the page live), then this
    // page's Scan joins it and Cancel Scan asks
    test('asks before canceling a scan that started while the page was open', async ({
      page,
      api,
    }) => {
      await openLibraryImport(page, api)
      await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
        startedElsewhere: true,
      })
      await api.jobEvents.idle()
      await expect(page.getByText('Another browser is scanning').first()).toBeVisible()
      await expect(cancelScanButton(page)).toBeDisabled()

      await page.getByTestId('scan-button').click()
      await api.wait('startLibraryImportScan-elsewhere')
      await expect(cancelScanButton(page)).toBeEnabled()
      await cancelScanButton(page).click()

      await expect(cancelJoinedModal(page)).toContainText('started from another browser')
      await cancelJoinedModal(page).getByRole('button', { name: 'Cancel the scan' }).click()
      await api.wait('cancelLibraryImportScan-elsewhere')
      await expect(scanError(page)).toContainText('You canceled this scan')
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
      await api.gotoSynced(secondTab, `/library-import?rootFolder=${incoming.id}`)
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
      await api.jobEvents.idle()
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
      await api.jobEvents.idle()
      await expect(secondTab.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
      await openHistory(secondTab)
      await expect(historyLines(secondTab)).toHaveCount(1)
      await expect(historyLines(secondTab).first()).toContainText('Finished')
    })

    // A tab keeps the scans it saw in its own session: the Jobs tab is open while the scans run, so it
    // saw the older one replaced
    test('Clear stale in one tab clears the history of the others', async ({ page, api }) => {
      const scans = {
        'scan-a': await api.stubLibraryImportScanJob(incoming.id, 'scan-a'),
        'scan-a2': await api.stubLibraryImportScanJob(incoming.id, 'scan-a2'),
      }
      await openLibraryImport(page, api)
      const jobsTab = await page.context().newPage()
      await api.gotoSynced(jobsTab, '/jobs')

      for (const [name, items] of [
        ['scan-a', []],
        ['scan-a2', [incomingBook]],
      ] as const) {
        await page.bringToFront()
        await startScan(page, api, name)
        scans[name].finish([...items])
        await api.jobEvents.idle()
        await waitForScanStatus(page, 'done')
      }
      // The server replaced the older scan when the newer one started
      await openHistory(page)
      await expect(historyLines(page)).toHaveCount(2)
      await expect(jobsTab.getByTestId('job-row')).toHaveCount(2)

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
      await api.jobEvents.idle()
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
      const context = page.context()
      await page.close()

      const reopened = await context.newPage()
      await api.gotoSynced(reopened, `/library-import?rootFolder=${incoming.id}`)
      await openHistory(reopened)
      await expect(historyLines(reopened)).toHaveCount(1)
      await expect(historyLines(reopened).first()).toContainText('Incoming')
    })
  })
})
