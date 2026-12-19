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
import type { ApiStubs } from '../support/api-stubs.js'
import { expect, test } from '../support/test.js'
import {
  cancelScanButton,
  cogButton,
  heldFolderList,
  incoming,
  incomingBook,
  jobEnd,
  openHistory,
  openLibraryImport,
  scanError,
  signedIn,
  startScan,
  stubScanFolders,
  toast,
  waitingModal,
  historyLines,
} from './support/library-import-scan-helpers.js'

// Two tabs of one browser, and the server's events between them: what one tab does, the other shows,
// each page with its own hub and its own tab id, the browser's storage shared. A page that misses
// events, the periodic check, the resync and the red message are in job-events-catch-up.spec.ts.

// A second tab of the page's browser, opened on a page of the app and synced with the server
async function openTab(page: Page, api: ApiStubs, url: string) {
  const tab = await page.context().newPage()
  await api.gotoSynced(tab, url)
  return tab
}

// Scan on Incoming while another browser scans Archive: the start is queued, and the tab is left for
// the Activity page before the server answers, so the answer reaches a page that is not Library Import
async function startQueuedAndLeaveForJobs(page: Page, api: ApiStubs) {
  await api.stubAccount(signedIn)
  const heldStart = heldFolderList()
  const scan = await api.stubLibraryImportScanJob(incoming.id, 'queued', {
    queuedBehind: { rootFolderPath: '/archive', startedAt: '2026-01-01T00:00:00Z' },
    holdStartUntil: heldStart.held,
  })
  await openLibraryImport(page, api)
  await page.getByTestId('scan-button').click()
  await expect.poll(() => api.calls('startLibraryImportScan-queued').length).toBe(1)
  // In the app, with no cog opened: opening it reads the jobs, in every tab
  await page.evaluate(() => {
    history.pushState({}, '', '/activity')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page).toHaveURL(/\/activity/)
  heldStart.release()
  return scan
}

const BADGE = '[data-testid="jobs-menu"] .notification-badge'

const attentionToast = (page: Page) =>
  page.locator('.toast-item', { hasText: 'A Library Import scan needs your attention' })

test.describe('two tabs of one browser, through the server events (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('a scan started in one tab ends with the same line in the other', async ({ page, api }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    const jobsTab = await openTab(page, api, '/jobs')
    await startScan(page, api, 'scan-a')
    await expect(jobsTab.getByTestId('job-row')).toContainText('Scanning Incoming')

    scan.finish([incomingBook])

    await expect(jobsTab.getByTestId('job-row')).toContainText('Scan of Incoming finished')
    await expect(jobsTab.getByTestId('job-row')).toContainText('1 unmatched book')
    await page.bringToFront()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
  })

  test('a scan queued in one tab toasts there only, and the question is answered once for every tab', async ({
    page,
    api,
  }) => {
    const otherTab = await openTab(page, api, '/jobs')
    await page.bringToFront()
    await startQueuedAndLeaveForJobs(page, api)
    // The toast is the starting tab's alone; the other tab lists the scan, waiting for the user
    await expect(attentionToast(page)).toBeVisible(jobEnd)
    await expect(otherTab.getByTestId('job-row')).toContainText('Waiting for you')
    await expect(toast(otherTab)).toHaveCount(0)

    // The question is asked where the scan's folder is shown, and answered there
    await otherTab.goto(`/library-import?rootFolder=${incoming.id}`)
    await expect(waitingModal(otherTab)).toBeVisible()
    await otherTab.getByTestId('waiting-decide').click()

    // The server's next event answers it for every tab: the toast goes, the scan is no longer waiting
    await expect(attentionToast(page)).toHaveCount(0)
    await api.gotoSynced(otherTab, '/jobs')
    await expect(otherTab.getByTestId('job-row')).not.toContainText('Waiting for you')
    // A tab opened afterwards does not ask
    const thirdTab = await openTab(page, api, `/library-import?rootFolder=${incoming.id}`)
    await expect(waitingModal(thirdTab)).toHaveCount(0)
  })

  test("a new tab's history is the server's list", async ({ page, api }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    const newTab = await openTab(page, api, `/library-import?rootFolder=${incoming.id}`)

    await openHistory(newTab)
    await expect(historyLines(newTab)).toHaveCount(1)
    await expect(historyLines(newTab).first()).toContainText('Finished')
  })

  test('a scan canceled in one tab says so in the other, and adds nothing in the tab that canceled', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    const otherTab = await openTab(page, api, `/library-import?rootFolder=${incoming.id}`)
    await page.bringToFront()

    await cancelScanButton(page).click()

    await expect(scanError(page)).toContainText('You canceled this scan')
    await expect(scanError(page)).not.toContainText('another')
    await expect(scanError(otherTab)).toContainText('canceled from another tab')
  })

  test("a scan canceled from another browser says so in both tabs, the browser's own start", async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    const otherTab = await openTab(page, api, `/library-import?rootFolder=${incoming.id}`)

    scan.cancel()

    await expect(scanError(page)).toContainText('canceled from another browser')
    await expect(scanError(otherTab)).toContainText('canceled from another browser')
  })

  // What the user reads or dismisses in a tab, the browser's other tabs follow
  test('a job read in the cog of one tab is read in the other', async ({ page, api }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    await api.gotoSynced(page, '/activity')
    const otherTab = await openTab(page, api, '/activity')
    const log: string[] = []
    const t0 = Date.now()
    for (const [n, t] of [
      ['A', page],
      ['B', otherTab],
    ] as const)
      t.on('request', (r) => {
        if (r.url().includes('job-events'))
          log.push(n + ' ' + (Date.now() - t0) + ' ' + (r.postData() ?? '').slice(20, 70))
      })
    log.push('FINISH ' + (Date.now() - t0))
    scan.finish([incomingBook])
    await expect(page.locator(BADGE)).toHaveText('1', jobEnd)
    await otherTab
      .locator(BADGE)
      .waitFor({ timeout: 4000 })
      .catch(async () => {
        console.log(
          'DBGB',
          log.join(' | '),
          await page.evaluate(() => document.visibilityState),
          await otherTab.evaluate(() => document.visibilityState),
          api.hubOf(page).connections(),
          api.hubOf(otherTab).connections(),
          api.hubOf(otherTab).totalConnections(),
          api.jobEvents.eventCount,
        )
      })
    await expect(otherTab.locator(BADGE)).toHaveText('1', jobEnd)

    await page.bringToFront()
    await cogButton(page).click()

    await expect(page.locator(BADGE)).toHaveCount(0)
    await expect(otherTab.locator(BADGE)).toHaveCount(0)
  })

  test('a stale scan dismissed on the Jobs page of one tab is gone from the other', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    await api.gotoSynced(page, '/jobs')
    const otherTab = await openTab(page, api, '/jobs')
    scan.finish([incomingBook])
    scan.expire()
    await expect(page.getByTestId('job-row')).toHaveCount(1, jobEnd)
    await expect(otherTab.getByTestId('job-row')).toHaveCount(1, jobEnd)

    await page.bringToFront()
    await page.getByTestId('job-dismiss').click()

    await expect(page.getByTestId('job-row')).toHaveCount(0)
    await expect(otherTab.getByTestId('job-row')).toHaveCount(0)
  })

  // Library moves are not scans: they stay where canary shows them, in the bell and the Activity list,
  // out of the cog and the Jobs page
  test('shows a library move in the bell and the Activity list, not among the jobs', async ({
    page,
    api,
  }) => {
    await api.stubAccount(signedIn)
    await page.route('**/api/v1/library/move', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: [
              {
                id: 'move-1',
                audiobookId: 98,
                status: 'Running',
                progress: 42,
                phase: 'Verifying source',
                requestedPath: '/library/Moved Book',
              },
            ],
          })
        : route.fallback(),
    )
    await api.gotoSynced(page, '/activity')

    await page.getByRole('button', { name: /notifications/i }).click()
    await expect(page.getByTestId('notifications-menu')).toContainText('Moving audiobook', jobEnd)
    await expect(page.getByTestId('notifications-menu')).toContainText('Verifying source')

    await api.gotoSynced(page, '/jobs')
    await expect(page.getByTestId('job-row')).toHaveCount(0)
  })
})
