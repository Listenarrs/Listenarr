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
import type { Page } from '@playwright/test'
import {
  incoming,
  incomingBook,
  openLibraryImport,
  pauseClock,
  signedIn,
  startScan,
  stubScanFolders,
  toast,
  waitForScanStatus,
  runUntil,
  REVEAL_MS,
} from './support/library-import-scan-helpers.js'

const GONE_LINE = 'Results no longer available: the server no longer has them'

const revealLine = (page: Page) => page.getByTestId('results-reveal-found')

// The server tells the page a job it holds changed (SignalR UnmatchedScanJobChanged); these stubs
// have no hub, so the page finds out at its next round, 30 s later (the safety net under the event)
test.describe('Library Import scans the server dropped, found at the page round (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubAccount(signedIn)
  })

  test('stages "Results no longer available" when the scan that found nothing expired', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([])
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await pauseClock(page)

    scan.expire()
    await runUntil(page, api.jobEvents, revealLine(page))

    await expect(revealLine(page)).toHaveText(GONE_LINE)
    await expect(page.getByTestId('results-gone')).toContainText('Results no longer available')
    await expect(toast(page)).toHaveCount(0)
    await page.clock.runFor(REVEAL_MS)
    await expect(revealLine(page)).toHaveCount(0)
    await waitForScanStatus(page, 'expired')
  })

  // The server replaces the folder's previous scan, and drops its results, when another browser's
  // scan of the folder starts: the rows stay under the wheel, they do not turn into "No scan results yet"
  test('keeps the rows under the wheel when another browser starts a scan that replaces theirs', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await expect(page.getByText('Found Book', { exact: true })).toBeVisible()
    await pauseClock(page)

    scan.replace('scan-b')
    await api.stubLibraryImportScanJob(incoming.id, 'scan-b', { startedElsewhere: true })
    api.serverLosesResults(incoming.id)
    await runUntil(page, api.jobEvents, page.getByTestId('results-reveal-pending-text'))

    await expect(page.getByTestId('results-reveal-pending-text')).toHaveText(
      'Another browser is scanning Incoming…',
    )
    await expect(page.getByText('Found Book', { exact: true })).toBeAttached()
    await expect(page.getByText('No scan results yet')).toHaveCount(0)
    await expect(page.getByTestId('results-gone')).toHaveCount(0)
  })

  test('shows a scan the server replaced as stale on the Jobs page', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([])
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    await api.gotoSynced(page, '/jobs')
    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(row.getByTestId('job-action')).toBeEnabled()

    scan.replace('another-browser-scan')

    await expect(row.getByTestId('job-action')).toBeDisabled()
    await expect(row.locator('.job-action-wrap')).toHaveAttribute(
      'title',
      /this scan was replaced by a more recent scan of the same folder/,
    )
  })

  // The replaced scan keeps its own end: a canceled one stays canceled, at the time it was canceled
  test('shows a canceled scan the server replaced as canceled, not as finished', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.cancel()
    await expect(page.getByTestId('scan-error')).toContainText('Scan canceled')
    await api.gotoSynced(page, '/jobs')
    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(row).toContainText('Scan of Incoming canceled')

    scan.replace('another-browser-scan')

    await expect(row.getByTestId('job-action')).toBeDisabled()
    await expect(row).toContainText('Scan of Incoming canceled')
    await expect(row).toContainText('canceled from another browser')
    await expect(row).not.toContainText('finished')
  })

  // The tab saw the scan run, never its end (it was canceled with nobody told): the drop's event says it
  test('shows a scan replaced before this tab saw it end as canceled, from the end the event carries', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await api.gotoSynced(page, '/jobs')
    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(row).toContainText('Scanning Incoming')

    scan.cancelUnseen()
    scan.replace('another-browser-scan')

    await expect(row.getByTestId('job-action')).toBeDisabled()
    await expect(row).toContainText('Scan of Incoming canceled')
    await expect(row).toContainText('canceled from another browser')
    await expect(row).not.toContainText('finished')
  })
})
