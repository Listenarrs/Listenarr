import { expect, libraryImportUnmatchedFixture, test } from '../support/test.js'
import {
  archive,
  cancelScanButton,
  incoming,
  incomingBook,
  jobEnd,
  openLibraryImport,
  RESULTS_KEPT_MS,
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
    const pageNow = await page.evaluate(() => Date.now())
    scan.finish([incomingBook], { expiresAt: new Date(pageNow + RESULTS_KEPT_MS).toISOString() })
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
    await page.clock.runFor(RESULTS_KEPT_MS)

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
    await expect(newTab.getByText('Scanning for unmatched audio files...')).toBeVisible()
  })
})
