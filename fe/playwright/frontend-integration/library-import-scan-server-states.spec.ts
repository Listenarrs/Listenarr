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
import { expect, libraryImportUnmatchedFixture, test } from '../support/test.js'
import {
  archive,
  cancelScanButton,
  incoming,
  incomingBook,
  jobEnd,
  openLibraryImport,
  pauseClock,
  SCAN_ROUND_MS,
  SCAN_POLL_MS,
  scanError,
  scanRunningModal,
  signedIn,
  startScan,
  stubScanFolders,
  waitForScanStatus,
  folderSelect,
} from './support/library-import-scan-helpers.js'

// What the server says about a scan job is what the page shows: a start it never answers, a job it
// replaced or no longer knows, an id it already ended, and a scan of another folder running when a
// tab opens. The page's clock moves the page's timers.
const START_RETRY_MS = 5_000
const START_MAX_TRIES = 5
// The first wait before a cancel the server did not answer is sent again
const CANCEL_RESEND_MS = 5_000

test.describe('Library Import scans as the server says (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('a start the server never answers fails after 5 tries, and the server is told once', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'down')
    scan.setUnreachable(true)
    await openLibraryImport(page, api)
    // Each try is counted between two moves of the clock: it must not move by itself
    await pauseClock(page)

    await page.getByTestId('scan-button').click()
    await api.wait('startLibraryImportScan-down')
    // The first try is the start; each later one asks about it after the wait
    for (let askedTimes = 1; askedTimes < START_MAX_TRIES; askedTimes++) {
      await page.clock.runFor(START_RETRY_MS)
      await expect.poll(() => api.calls('getLibraryImportScanStatus-down').length).toBe(askedTimes)
    }

    await expect(scanError(page)).toContainText('did not answer the start of this scan')
    await api.wait('failLibraryImportScan-down')
    expect(api.calls('failLibraryImportScan-down')[0]!.request.body).toEqual({
      reason: 'start-unanswered',
    })
    // Over: nothing more is asked or sent
    await page.clock.runFor(START_RETRY_MS * 4)
    expect(api.calls('failLibraryImportScan-down')).toHaveLength(1)
    expect(api.calls('getLibraryImportScanStatus-down')).toHaveLength(START_MAX_TRIES - 1)
    await expect(cancelScanButton(page)).toBeDisabled()
  })

  // The start never reached the server: it knows nothing of the id, which the page learns from the 404
  // of its question, and sends the start again
  test('a start the server never received is sent again once it answers', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'lost')
    scan.setUnreachable(true)
    await openLibraryImport(page, api)
    await page.getByTestId('scan-button').click()
    await api.wait('startLibraryImportScan-lost')

    scan.setUnreachable(false)
    await page.clock.runFor(START_RETRY_MS)

    await expect.poll(() => api.calls('startLibraryImportScan-lost').length).toBe(2)
    await waitForScanStatus(page, 'running')
    expect(api.calls('failLibraryImportScan-lost')).toHaveLength(0)
  })

  // The cancel is saved before it is sent: the server not answering it leaves the scan canceling,
  // blocked, until a later send gets its answer
  test('a cancel the server does not answer is sent again, and ends the scan once answered', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'cancel-down')
    await openLibraryImport(page, api)
    await startScan(page, api, 'cancel-down')
    scan.setUnreachable(true)

    await cancelScanButton(page).click()
    await api.wait('cancelLibraryImportScan-cancel-down')
    await waitForScanStatus(page, 'canceling')
    scan.setUnreachable(false)
    await page.clock.runFor(CANCEL_RESEND_MS)

    await waitForScanStatus(page, 'canceled')
    expect(api.calls('cancelLibraryImportScan-cancel-down')).toHaveLength(2)
  })

  // Canceled while its start is unanswered: the server did not know the id, and keeps it canceled
  test('a scan canceled while its start is unanswered ends canceled, and its late start is refused', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'unanswered')
    scan.setUnreachable(true)
    await openLibraryImport(page, api)
    await page.getByTestId('scan-button').click()
    await api.wait('startLibraryImportScan-unanswered')
    scan.setUnreachable(false)

    await cancelScanButton(page).click()
    await api.wait('cancelLibraryImportScan-unanswered')

    await waitForScanStatus(page, 'canceled')
    await expect(scanError(page)).toContainText('You canceled this scan')
    // A start of the same id reaching the server now is refused as ended
    const sentJobExternalId = api.calls('startLibraryImportScan-unanswered')[0]!.request.body
      ?.jobExternalId
    const lateStart = await page.evaluate(
      async (jobExternalId) =>
        (
          await fetch('/api/v1/rootfolders/1/scan-unmatched', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jobExternalId }),
          })
        ).status,
      sentJobExternalId,
    )
    expect(lateStart).toBe(409)
  })

  test('a start of an id the server already ended shows how it ended, and runs nothing', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'ended', {
      endedBeforeStart: { status: 'Canceled' },
    })
    await openLibraryImport(page, api)

    await page.getByTestId('scan-button').click()
    await api.wait('startLibraryImportScan-ended')

    await expect(scanError(page)).toContainText('Scan canceled')
    await expect(cancelScanButton(page)).toBeDisabled()
  })

  test('a folder whose scan the server replaced shows the newer results', async ({ page, api }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    // Another browser scanned the folder again: the server replaced this job, and the folder's saved
    // results are the newer scan's
    const newerBook = libraryImportUnmatchedFixture({
      fullPath: '/incoming/Author/Newer Book/Newer Book.m4b',
      relativePath: 'Author/Newer Book',
      bookFolder: '/incoming/Author/Newer Book',
      title: 'Newer Book',
      author: 'Author',
    })
    await api.stubLibraryImportSavedResults(incoming.id, [newerBook], 'savedNewer')
    scan.replace('another-browser-scan')
    await page.clock.runFor(SCAN_ROUND_MS)

    await expect(page.locator('.import-row', { hasText: 'Newer Book' })).toBeVisible(jobEnd)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toHaveCount(0)
    await waitForScanStatus(page, 'replaced')
  })

  test('a running scan the server no longer knows (a restart) turns invalid', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    scan.forget()
    await page.clock.runFor(SCAN_POLL_MS)

    await waitForScanStatus(page, 'invalid')
    await expect(page.getByTestId('results-gone')).toBeVisible()
    await expect(cancelScanButton(page)).toBeDisabled()
    // The Jobs page does not say it finished: the server has no trace of it
    await page.goto('/jobs')
    await expect(page.getByTestId('job-row')).toContainText('no longer known to the server')
    await expect(page.getByTestId('job-row')).not.toContainText('unmatched books')
  })

  // A link of Settings opened in a tab of its own: the tab has no scan in memory when it opens, and
  // the browser's scan of another folder is running
  test('a tab opened to scan a folder while another folder is scanned says so and starts nothing', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    const newTab = await page.context().newPage()
    await newTab.goto(`/library-import?rootFolder=${archive.id}&scan=1`)

    await expect(scanRunningModal(newTab)).toContainText('A scan is already running')
    await expect(scanRunningModal(newTab)).toContainText('Incoming')
    await expect(folderSelect(newTab)).toHaveValue(String(archive.id))
    expect(api.calls('startLibraryImportScan-scan-b')).toHaveLength(0)
  })

  test('a tab opened on no folder shows the folder of the scan running', async ({ page, api }) => {
    await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api, archive.id)
    await startScan(page, api, 'scan-b')

    const newTab = await page.context().newPage()
    await newTab.goto('/library-import')

    await expect(folderSelect(newTab)).toHaveValue(String(archive.id))
    await expect(newTab.getByTestId('results-reveal-pending')).toBeVisible()
  })
})
