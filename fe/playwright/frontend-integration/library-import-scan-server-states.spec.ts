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
  openLibraryImport,
  pauseClock,
  runClockUntil,
  scanError,
  scanRunningModal,
  signedIn,
  startScan,
  stubScanFolders,
  waitForScanStatus,
  folderSelect,
  expectJobBarStates,
  goInApp,
} from './support/library-import-scan-helpers.js'

// What the server says about a scan is what the page shows: a start it never answers, a start it
// refuses, a scan it replaced or lost in a restart, and a scan of another folder running when a tab
// opens. The page's clock moves the page's timers (the service sends a request again after 1, 2 and 4 s).
const FIRST_RESEND_MS = 1_000
const SECOND_RESEND_MS = 2_000
const LAST_RESEND_MS = 4_000
const RESEND_STEP_MS = 100

test.describe('Library Import scans as the server says (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('a start the server never answers fails after its tries, and the server is told once', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportScanJob(incoming.id, 'down')
    await openLibraryImport(page, api)
    // Each try is counted between two moves of the clock: it must not move by itself
    await pauseClock(page)
    api.jobEvents.unreachable = true

    await page.getByTestId('scan-button').click()
    await expect.poll(() => api.jobEvents.commandsReceived).toBeGreaterThan(0)
    for (const wait of [FIRST_RESEND_MS, SECOND_RESEND_MS, LAST_RESEND_MS]) {
      const tries = api.jobEvents.commandsReceived
      // The page sets its resend timer when the refusal reaches it, in real time: the clock moves a step
      // at a time until the try comes, and the try may not come before its delay has passed
      let moved = 0
      await runClockUntil(
        page,
        {
          idle: async () => {
            await api.jobEvents.idle()
            moved += RESEND_STEP_MS
          },
        },
        () => api.jobEvents.commandsReceived > tries,
        RESEND_STEP_MS,
        'the page to send the command again',
      )
      expect(api.jobEvents.commandsReceived).toBeGreaterThan(tries)
      expect(moved).toBeGreaterThanOrEqual(wait - RESEND_STEP_MS)
    }

    await expect(scanError(page)).toContainText('did not answer the start of this scan')
    // The server is back: it is told the page gave up, so a start that reaches it later is refused
    api.jobEvents.unreachable = false
    await runClockUntil(
      page,
      api.jobEvents,
      () => api.calls('failLibraryImportScan-down').length > 0,
    )
    await api.wait('failLibraryImportScan-down')
    expect(api.calls('failLibraryImportScan-down')[0]!.request.body.payload.reason).toBe(
      'start-unanswered',
    )
    expect(api.calls('startLibraryImportScan-down')).toHaveLength(0)
    await expect(cancelScanButton(page)).toBeDisabled()
  })

  // The start never reached the server: the request is sent again, and the scan runs once it answers
  test('a start the server never received is sent again once it answers', async ({ page, api }) => {
    await page.clock.install()
    await api.stubLibraryImportScanJob(incoming.id, 'lost')
    await openLibraryImport(page, api)
    await pauseClock(page)
    api.jobEvents.unreachable = true
    await page.getByTestId('scan-button').click()
    await expect.poll(() => api.jobEvents.commandsReceived).toBeGreaterThan(0)

    api.jobEvents.unreachable = false
    await runClockUntil(
      page,
      api.jobEvents,
      () => api.calls('startLibraryImportScan-lost').length > 0,
    )

    await api.wait('startLibraryImportScan-lost')
    await waitForScanStatus(page, 'running')
    expect(api.calls('failLibraryImportScan-lost')).toHaveLength(0)
  })

  // The server joined the start to another browser's scan, but its answer was lost; that scan ended since
  // and the page missed its event: the start sent again is answered with how the scan ended
  test('a joining start whose answer was lost shows the end of the joined scan when it is sent again', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'joined', {
      startedElsewhere: true,
      loseFirstStartAnswer: true,
    })
    await openLibraryImport(page, api)
    await pauseClock(page)
    api.jobEvents.mute(api.hubOf(page))
    await page.getByTestId('scan-button').click()
    await expect.poll(() => api.calls('startLibraryImportScan-joined').length).toBe(1)
    scan.finish([incomingBook])
    await expect.poll(() => api.jobEvents.eventCount).toBeGreaterThan(1)

    await runClockUntil(
      page,
      api.jobEvents,
      () => api.calls('startLibraryImportScan-joined').length > 1,
    )

    // The page asked again and says what happened to the scan it joined; it started none of its own
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await expect(scanError(page)).toHaveCount(0)
    expect(
      api.calls('startLibraryImportScan-joined').map((call) => call.request.body.resend),
    ).toEqual([false, true])
  })

  // The cancel is shown at once: the server not answering it leaves the scan canceling, blocked, until
  // the request is sent again and answered
  test('a cancel the server does not answer is sent again, and ends the scan once answered', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportScanJob(incoming.id, 'cancel-down')
    await openLibraryImport(page, api)
    await startScan(page, api, 'cancel-down')
    await pauseClock(page)
    api.jobEvents.unreachable = true

    await cancelScanButton(page).click()
    await expect.poll(() => api.jobEvents.commandsReceived).toBeGreaterThan(0)
    await waitForScanStatus(page, 'canceling')
    api.jobEvents.unreachable = false
    await runClockUntil(
      page,
      api.jobEvents,
      () => api.calls('cancelLibraryImportScan-cancel-down').length > 0,
    )

    await waitForScanStatus(page, 'canceled')
    expect(api.calls('cancelLibraryImportScan-cancel-down')).toHaveLength(1)
  })

  // Canceled while its start is unanswered: the cancel goes once the server answers which scan it is
  test('a scan canceled while its start is unanswered is canceled once the start is answered', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportScanJob(incoming.id, 'unanswered')
    await openLibraryImport(page, api)
    await pauseClock(page)
    api.jobEvents.unreachable = true
    await page.getByTestId('scan-button').click()
    await expect.poll(() => api.jobEvents.commandsReceived).toBeGreaterThan(0)

    await cancelScanButton(page).click()
    api.jobEvents.unreachable = false
    await runClockUntil(
      page,
      api.jobEvents,
      () => api.calls('cancelLibraryImportScan-unanswered').length > 0,
    )

    await api.wait('cancelLibraryImportScan-unanswered')
    await waitForScanStatus(page, 'canceled')
    await expect(scanError(page)).toContainText('You canceled this scan')
  })

  test("a start the server refuses shows the server's words, and runs nothing", async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'refused', {
      refuseStartWith: {
        statusCode: 409,
        code: 'root_folder_scan_unavailable',
        message: 'This folder is not currently available.',
      },
    })
    await openLibraryImport(page, api)

    await page.getByTestId('scan-button').click()

    await expect(scanError(page)).toContainText('This folder is not currently available.')
    await expect(cancelScanButton(page)).toBeDisabled()
  })

  test('a folder whose scan the server replaced shows the newer results', async ({ page, api }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()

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
    await page.clock.runFor(1_000)

    await expect(page.locator('.import-row', { hasText: 'Newer Book' })).toBeVisible()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toHaveCount(0)
    await waitForScanStatus(page, 'replaced')
  })

  // The server restarted: it holds no scan any more, and says so to the page that reconnects
  test('a running scan the server lost in a restart ends failed on the page once it reconnects', async ({
    page,
    api,
  }) => {
    // The page reconnects after its own delay, which its clock moves, then catches up
    await page.clock.install()
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    const hub = api.hubOf(page)
    const connectionsBefore = hub.totalConnections()
    await pauseClock(page)

    await api.jobEvents.restart()
    await runClockUntil(page, api.jobEvents, () => hub.totalConnections() > connectionsBefore)
    // Reconnected: its catch-up and resync run on the page clock too, so it runs again
    await page.clock.resume()

    await api.jobEvents.idle()
    await expect(page.locator('[data-scan-status="running"]')).toHaveCount(0)
    await expect(scanError(page)).toContainText('The server restarted during this scan')
    await expect(page.getByTestId('scan-button')).toBeEnabled()
    // The Jobs page says it failed too, as for any other failed scan (a move inside the app: a new load would
    // find the restarted server with no scan)
    await goInApp(page, '/jobs')
    await expectJobBarStates(page.getByTestId('job-row'), ['failed'])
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
    await api.gotoSynced(newTab, `/library-import?rootFolder=${archive.id}&scan=1`)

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
    await api.gotoSynced(newTab, '/library-import')

    await expect(folderSelect(newTab)).toHaveValue(String(archive.id))
    await expect(newTab.getByTestId('results-reveal-pending')).toBeVisible()
  })
})
