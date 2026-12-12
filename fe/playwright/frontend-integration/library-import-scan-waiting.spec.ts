import type { Page } from '@playwright/test'
import type { ApiStubs } from '../support/api-stubs.js'
import { expect, test } from '../support/test.js'
import {
  heldFolderList,
  incoming,
  incomingBook,
  jobEnd,
  joinScanElsewhere,
  openLibraryImport,
  SCAN_POLL_MS,
  scanningPanel,
  signedIn,
  stubScanFolders,
  toast,
  waitForScanStatus,
  waitingModal,
  cogButton,
} from './support/library-import-scan-helpers.js'

// A Library Import scan that waits for the user: it joined another browser's scan of its folder, or
// it is queued behind another browser's scan of another folder. Left alone, the page settles it by
// itself once the other scan ends, and says so. The page's clock moves the 5 s poll.
const behindArchive = { rootFolderPath: '/archive', startedAt: '2026-01-01T00:00:00Z' }

// Scan on Incoming while another browser scans Archive: the start is queued, and the page is left for
// the Jobs page (inside the app) before the server answers, so the answer reaches a page that is not
// Library Import
async function startQueuedAndLeaveForJobs(page: Page, api: ApiStubs) {
  // Signed in: the app's authenticated start restores the session's scans on any page
  await api.stubAccount(signedIn)
  const heldStart = heldFolderList()
  const scan = await api.stubLibraryImportScanJob(incoming.id, 'queued', {
    queuedBehind: behindArchive,
    holdStartUntil: heldStart.held,
  })
  await openLibraryImport(page, api)
  await page.getByTestId('scan-button').click()
  await expect.poll(() => api.calls('startLibraryImportScan-queued').length).toBe(1)
  await cogButton(page).click()
  await page.getByRole('link', { name: 'View jobs' }).click()
  await expect(page).toHaveURL(/\/jobs/)
  heldStart.release()
  return scan
}

const attentionToast = (page: Page) =>
  page.locator('.toast-item', { hasText: 'A Library Import scan needs your attention' })

test.describe('Library Import scans waiting for the user (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  // The scan is the browser's, so every tab asks: the one that decides settles it for the others
  for (const [decision, button] of [
    ['follow it', 'waiting-decide'],
    ['cancel my scan', 'waiting-cancel'],
  ] as const)
    test(`the modal goes in another tab, with no toast, once the user chose to ${decision}`, async ({
      page,
      api,
    }) => {
      await joinScanElsewhere(page, api, { decide: false })
      const otherTab = await page.context().newPage()
      await otherTab.goto(`/library-import?rootFolder=${incoming.id}`)
      await expect(waitingModal(otherTab)).toBeVisible()

      await page.getByTestId(button).click()

      // Both tabs are past the question: the one whose start was answered says nothing on Library
      // Import (the modal asks there), nor does the other
      await expect(waitingModal(otherTab)).toHaveCount(0)
      await expect(waitingModal(page)).toHaveCount(0)
      await expect(toast(page)).toHaveCount(0)
      await expect(toast(otherTab)).toHaveCount(0)
    })

  // No way to close it: closing is no answer, and the scan would go on waiting
  test('the modal stays, and cancels nothing, when Escape or its backdrop is pressed', async ({
    page,
    api,
  }) => {
    await joinScanElsewhere(page, api, { decide: false })

    await page.keyboard.press('Escape')
    await page.locator('.modal-overlay').click({ position: { x: 2, y: 2 } })

    await expect(waitingModal(page)).toBeVisible()
    expect(api.calls('cancelLibraryImportScan-elsewhere')).toHaveLength(0)
    await waitForScanStatus(page, 'running')
  })

  // The scan has no question to ask of the Jobs page: it ends here, and stops nothing of the other browser
  test('Cancel on the Jobs page ends a scan still waiting without a question or a request', async ({
    page,
    api,
  }) => {
    await joinScanElsewhere(page, api, { decide: false })
    const jobsTab = await page.context().newPage()
    await jobsTab.goto('/jobs')

    await jobsTab.getByTestId('job-cancel').click()

    await expect(jobsTab.getByTestId('job-row')).toContainText('canceled')
    await expect(jobsTab.getByTestId('cancel-joined-modal')).toHaveCount(0)
    expect(api.calls('cancelLibraryImportScan-elsewhere')).toHaveLength(0)
  })

  // Only the tab whose start was answered tells the user, once: a reload finds the scan waiting
  test('a reload tells nothing: the Jobs page lists the scan waiting, with no toast', async ({
    page,
    api,
  }) => {
    await startQueuedAndLeaveForJobs(page, api)
    await expect(attentionToast(page)).toBeVisible(jobEnd)
    const askedBeforeReload = api.calls('getLibraryImportScanStatus-queued').length

    await page.reload()

    await expect(page.getByTestId('job-row')).toContainText('Waiting for you')
    // The reloaded page restored the scan and asked the server about it: past the point where a
    // toast for a restored scan would have been raised
    await expect
      .poll(() => api.calls('getLibraryImportScanStatus-queued').length)
      .toBeGreaterThan(askedBeforeReload)
    await expect(toast(page)).toHaveCount(0)
  })

  // The toast leads to a question: once it is answered (here or in another tab) it goes
  test('the toast of a waiting scan goes once the user decided in another tab', async ({
    page,
    api,
  }) => {
    await startQueuedAndLeaveForJobs(page, api)
    await expect(attentionToast(page)).toBeVisible(jobEnd)

    const otherTab = await page.context().newPage()
    await otherTab.goto(`/library-import?rootFolder=${incoming.id}`)
    await otherTab.getByTestId('waiting-decide').click()

    await expect(attentionToast(page)).toHaveCount(0)
  })

  test('settles by itself when that scan completes: joins its results and says so', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await joinScanElsewhere(page, api, { decide: false })

    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)

    await expect(waitingModal(page)).toHaveCount(0)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
    await expect(toast(page)).toContainText("joined the other scan's results")
  })

  test('starts its own scan, and says so, when that scan is canceled while it waits', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // The one registered last sees a start first: the other browser's scan, while it runs
    const own = await api.stubLibraryImportScanJob(incoming.id, 'own')
    const scan = await joinScanElsewhere(page, api, { decide: false })
    expect(api.calls('startLibraryImportScan-own')).toHaveLength(0)

    scan.cancel()
    await page.clock.runFor(SCAN_POLL_MS)

    await api.wait('startLibraryImportScan-own')
    await expect(waitingModal(page)).toHaveCount(0)
    await expect(scanningPanel(page)).toBeVisible()
    await expect(toast(page)).toContainText('the other scan was canceled: started your own')
    own.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
  })

  // Another browser scans another folder: one scan at a time, so this page's start is queued behind it.
  // The user is told on whatever page they are on, and the scan starts by itself when its turn comes
  test.describe("a Scan queued behind another browser's scan of another folder", () => {
    test('tells so on another page, then starts by itself when its turn comes', async ({
      page,
      api,
    }) => {
      await page.clock.install()
      const scan = await startQueuedAndLeaveForJobs(page, api)

      await expect(attentionToast(page)).toBeVisible(jobEnd)
      // The job is still in progress, and the page says it waits for the user
      await expect(page.getByTestId('job-row')).toContainText('Waiting for you')

      // The toast leads to the scan's folder, where the modal asks
      await attentionToast(page).getByTestId('toast-link').click()
      await expect(waitingModal(page)).toContainText('Archive')

      scan.run()
      await page.clock.runFor(SCAN_POLL_MS)
      await expect(waitingModal(page)).toHaveCount(0)
      await waitForScanStatus(page, 'running')
      await expect(toast(page).filter({ hasText: 'started after the other scan' })).toBeVisible()
    })
  })
})
