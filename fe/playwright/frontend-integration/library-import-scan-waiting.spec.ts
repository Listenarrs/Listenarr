import type { Page } from '@playwright/test'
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
test.describe('Library Import scans waiting for the user (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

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
    const behindArchive = { rootFolderPath: '/archive', startedAt: '2026-01-01T00:00:00Z' }
    const attentionToast = (page: Page) =>
      page.locator('.toast-item', { hasText: 'A Library Import scan needs your attention' })

    test('tells so on another page, then starts by itself when its turn comes', async ({
      page,
      api,
    }) => {
      await page.clock.install()
      // Signed in: the app's authenticated start restores the session's scans on any page
      await api.stubAccount(signedIn)
      // The answer is held back: the page leaves Library Import before it comes
      const heldStart = heldFolderList()
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'queued', {
        queuedBehind: behindArchive,
        holdStartUntil: heldStart.held,
      })
      await openLibraryImport(page, api)
      await page.getByTestId('scan-button').click()
      await expect.poll(() => api.calls('startLibraryImportScan-queued').length).toBe(1)
      // Left for the Jobs page (inside the app) before the server answers
      await cogButton(page).click()
      await page.getByRole('link', { name: 'View jobs' }).click()
      await expect(page).toHaveURL(/\/jobs/)
      heldStart.release()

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
