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
  heldFolderList,
  incoming,
  openLibraryImport,
  queueScanBehindArchive,
  signedIn,
  stubScanFolders,
  toast,
  waitForScanStatus,
  waitingModal,
  pauseClock,
  cogButton,
  goInApp,
} from './support/library-import-scan-helpers.js'

// A Library Import scan that waits for the user: it is queued behind another browser's scan of
// another folder. Left alone, the page settles it by itself once the other scan ends, and says so.
// (A start that joins another browser's scan of its folder waits for nobody: see the scan tasks
// spec.) The server's events reach the page at once.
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
    ['queue my scan', 'waiting-decide'],
    ['cancel my scan', 'waiting-cancel'],
  ] as const)
    test(`the modal goes in another tab, with no toast, once the user chose to ${decision}`, async ({
      page,
      api,
    }) => {
      await queueScanBehindArchive(page, api)
      const otherTab = await page.context().newPage()
      await api.gotoSynced(otherTab, `/library-import?rootFolder=${incoming.id}`)
      await expect(waitingModal(otherTab)).toBeVisible()

      await page.getByTestId(button).click()

      // Both tabs are past the question: the one whose start was answered says nothing on Library
      // Import (the modal asks there), nor does the other
      await expect(waitingModal(otherTab)).toHaveCount(0)
      await expect(waitingModal(page)).toHaveCount(0)
      await expect(toast(page)).toHaveCount(0)
      await expect(toast(otherTab)).toHaveCount(0)
    })

  test('the modal offers Queue my scan and Cancel my scan', async ({ page, api }) => {
    await queueScanBehindArchive(page, api)

    await expect(waitingModal(page)).toContainText('Another scan is running: yours starts after it')
    await expect(waitingModal(page).getByRole('button', { name: 'Queue my scan' })).toBeVisible()
    await expect(waitingModal(page).getByRole('button', { name: 'Cancel my scan' })).toBeVisible()
  })

  // No way to close it: closing is no answer, and the scan would go on waiting
  test('the modal stays, and cancels nothing, when Escape or its backdrop is pressed', async ({
    page,
    api,
  }) => {
    await queueScanBehindArchive(page, api)

    await page.keyboard.press('Escape')
    await page.locator('.modal-overlay').click({ position: { x: 2, y: 2 } })

    await expect(waitingModal(page)).toBeVisible()
    expect(api.calls('cancelLibraryImportScan-queued')).toHaveLength(0)
    await waitForScanStatus(page, 'queued')
  })

  // Only the tab whose start was answered tells the user, once: a reload finds the scan waiting
  test('a reload tells nothing: the Jobs page lists the scan waiting, with no toast', async ({
    page,
    api,
  }) => {
    await startQueuedAndLeaveForJobs(page, api)
    await expect(attentionToast(page)).toBeVisible()
    const listedBeforeReload = api.calls('getLibraryImportScanJobs').length

    await page.reload()

    await expect(page.getByTestId('job-row')).toContainText('Waiting for you')
    // The reloaded page asked the server for its jobs and got the scan back: past the point where a
    // toast for a restored scan would have been raised
    await expect
      .poll(() => api.calls('getLibraryImportScanJobs').length)
      .toBeGreaterThan(listedBeforeReload)
    await expect(toast(page)).toHaveCount(0)
  })

  // The toast leads to a question: once it is answered (here or in another tab) it goes
  test('the toast of a waiting scan goes once the user decided in another tab', async ({
    page,
    api,
  }) => {
    await startQueuedAndLeaveForJobs(page, api)
    await expect(attentionToast(page)).toBeVisible()

    const otherTab = await page.context().newPage()
    await api.gotoSynced(otherTab, `/library-import?rootFolder=${incoming.id}`)
    await otherTab.getByTestId('waiting-decide').click()

    await expect(attentionToast(page)).toHaveCount(0)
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

      await expect(attentionToast(page)).toBeVisible()
      // The job is still in progress, and the page says it waits for the user
      await expect(page.getByTestId('job-row')).toContainText('Waiting for you')

      // The toast stays while the clock is held
      await pauseClock(page)
      scan.run()
      // Not on Library Import: a toast says it started by itself
      await expect(toast(page).filter({ hasText: 'started after the other scan' })).toBeVisible()
      // The Jobs page lists the scan as running now, and says why it started
      await expect(page.getByTestId('job-row')).toContainText('Settled automatically')
      await expect(page.getByTestId('job-row')).not.toContainText('Waiting for you')
    })

    test("leads to the scan's folder, where its wheel says it started, with no toast", async ({
      page,
      api,
    }) => {
      await page.clock.install()
      const scan = await startQueuedAndLeaveForJobs(page, api)
      await expect(attentionToast(page)).toBeVisible()

      // The toast leads to the scan's folder, where the modal asks
      await attentionToast(page).getByTestId('toast-link').click()
      await expect(waitingModal(page)).toContainText('Archive')
      await expect(waitingModal(page).getByRole('button', { name: 'Queue my scan' })).toBeVisible()

      scan.run()
      await expect(waitingModal(page)).toHaveCount(0)
      await waitForScanStatus(page, 'running')
      // On Library Import the wheel says it; nothing else does
      await expect(page.getByTestId('results-reveal-pending-text')).toHaveText('Scanning Incoming…')
      await expect(toast(page).filter({ hasText: 'started after the other scan' })).toHaveCount(0)
    })
  })

  // Cancel a scan and start another at once: the worker may still be inside the canceled scan, which is
  // the one the new start is queued behind. It asks nothing, and runs on its own
  test.describe('behind a scan that ended while its worker is still inside it', () => {
    const behindCanceled = { rootFolderPath: '/incoming', startedAt: '2026-01-01T00:00:00Z' }

    test('asks nothing: the status line says what it waits for, and it runs on its own', async ({
      page,
      api,
    }) => {
      await api.stubAccount(signedIn)
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'again', {
        queuedBehind: { ...behindCanceled, status: 'Canceled' },
      })
      await openLibraryImport(page, api)

      await page.getByTestId('scan-button').click()
      await waitForScanStatus(page, 'queued')

      await expect(waitingModal(page)).toHaveCount(0)
      await expect(page.getByTestId('scan-notice')).toHaveText(
        'Waiting for the canceled scan to stop',
      )
      await goInApp(page, '/jobs')
      await expect(page.getByTestId('job-row')).toContainText(
        'waiting for the canceled scan to stop',
      )
      await expect(page.getByTestId('job-row')).not.toContainText('Waiting for you')
      await expect(attentionToast(page)).toHaveCount(0)

      scan.run()
      await expect(page.getByTestId('job-row')).not.toContainText('waiting for the canceled scan')
      // It settled by itself, though nobody had a choice: no toast about it
      await expect(toast(page)).toHaveCount(0)
    })
  })
})
