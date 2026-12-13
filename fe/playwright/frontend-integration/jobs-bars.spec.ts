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
  cogButton,
  incoming,
  incomingBook,
  jobEnd,
  openLibraryImport,
  pauseClock,
  SCAN_POLL_MS,
  signedIn,
  startScan,
  stubScanFolders,
  waitForScanStatus,
} from './support/library-import-scan-helpers.js'

// The reveal of a job changing state: its line stays readable for 300 ms, then fades over 200 ms
const REVEAL_MS = 500
// The status palette (base.css): progress blue, success green, error red, idle grey
const BLUE = 'rgb(52, 152, 219)'
const GREEN = 'rgb(46, 204, 113)'
// How many scans make the table longer than its fixed height
const MANY_SCANS = 12

const FINISHED_LINE = 'Scan of Incoming finished: 1 unmatched book'
const runningBar = (page: Page) =>
  page.getByRole('progressbar', { name: 'Scanning Incoming for unmatched files: running' })

test.describe('the bars of the jobs, on the Jobs page and in the cog (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubAccount(signedIn)
  })

  test('shows a scan running, then finished, on the Jobs page: its bar, its colours, the reveal and the legend', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await page.goto('/jobs')
    await pauseClock(page)
    const row = page.getByTestId('job-row')

    await expect(runningBar(page)).toBeVisible()
    await expect(runningBar(page).locator('.status-bar')).toHaveCSS('background-color', BLUE)
    await expect(row.locator('.col-source')).toHaveText('This browser')
    // The legend is always in view, whatever the jobs
    await expect(page.getByTestId('jobs-legend')).toBeInViewport()
    await expect(page.getByTestId('jobs-legend').locator('li')).toHaveText([
      'Waiting',
      'Running',
      'Done',
      'Failed',
      'Canceled',
      'Stale',
    ])

    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)

    await expect(page.getByTestId('job-change-line')).toHaveText(FINISHED_LINE)
    // Greyed while the line is read, in its new section
    await expect(row.locator('.col-title')).toHaveCSS('opacity', '0.35')
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (1)'])
    const doneBar = page.getByRole('progressbar', { name: /: done$/ })
    await expect(doneBar.locator('.status-bar-fill')).toHaveCSS('background-color', GREEN)
    await expect(doneBar.locator('.status-bar-fill')).toHaveCSS('width', /^[1-9]/)
    await page.clock.runFor(REVEAL_MS)
    await expect(page.getByTestId('job-change-line')).toHaveCount(0)
    await expect(row.locator('.col-title')).toHaveCSS('opacity', '1')
  })

  test('shows no reveal when the Jobs page opens on a finished scan', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)
    await waitForScanStatus(page, 'done', jobEnd)

    await page.goto('/jobs')

    await expect(page.getByRole('progressbar', { name: /: done$/ })).toBeVisible()
    await expect(page.getByTestId('job-change-line')).toHaveCount(0)
  })

  test('draws the same bar under the job in the open cog, with the legend, and reveals its end', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await page.goto('/jobs')
    await pauseClock(page)
    await cogButton(page).click()
    const menu = page.getByTestId('jobs-menu')

    await expect(menu.getByRole('progressbar', { name: /: running$/ })).toBeVisible()
    await expect(menu.getByTestId('jobs-legend')).toBeVisible()
    await expect(menu.getByTestId('jobs-legend').locator('li')).toHaveCount(6)

    scan.finish([incomingBook])
    await page.clock.runFor(SCAN_POLL_MS)

    await expect(menu.getByTestId('job-change-line')).toHaveText(FINISHED_LINE)
    await page.clock.runFor(REVEAL_MS)
    await expect(menu.getByTestId('job-change-line')).toHaveCount(0)
    await expect(menu.getByRole('progressbar', { name: /: done$/ })).toBeVisible()
  })

  test('keeps the table one height, scrolling inside it under a header and section titles that stay', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    const finishScan = async (name: string) => {
      const scan = await api.stubLibraryImportScanJob(incoming.id, name)
      await startScan(page, api, name)
      scan.finish([])
      await page.clock.runFor(SCAN_POLL_MS)
      await waitForScanStatus(page, 'done', jobEnd)
    }
    await finishScan('scan-0')
    await page.goto('/jobs')
    const table = page.locator('.jobs-grid-container')
    const oneJob = (await table.boundingBox())!

    await openLibraryImport(page, api)
    for (let scanIndex = 1; scanIndex <= MANY_SCANS; scanIndex++)
      await finishScan(`scan-${scanIndex}`)
    await page.goto('/jobs')

    const manyJobs = (await table.boundingBox())!
    expect(manyJobs.height).toBe(oneJob.height)
    expect(manyJobs.y).toBe(oneJob.y)
    expect(await table.evaluate((grid) => grid.scrollHeight > grid.clientHeight)).toBe(true)
    // The legend stays in view under the table
    await expect(page.getByTestId('jobs-legend')).toBeInViewport()

    // The page may scroll smoothly: measured once the table is at its end
    await table.evaluate((grid) => grid.scrollTo(0, grid.scrollHeight))
    await expect
      .poll(() =>
        table.evaluate((grid) => grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 1),
      )
      .toBe(true)
    // Inside the grid's own border
    const tableTop =
      (await table.boundingBox())!.y + (await table.evaluate((grid) => grid.clientTop))
    const header = (await page.locator('.jobs-header').boundingBox())!
    const staleTitle = (await page.getByTestId('jobs-section').last().boundingBox())!
    expect(header.y).toBeCloseTo(tableTop, 0)
    expect(staleTitle.y).toBeCloseTo(header.y + header.height, 0)
  })

  test('keeps the card list in the same fixed area on a phone, the legend in view', async ({
    page,
    api,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 })
    await page.clock.install()
    await openLibraryImport(page, api)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await startScan(page, api, 'scan-a')
    scan.finish([])
    await page.clock.runFor(SCAN_POLL_MS)
    await waitForScanStatus(page, 'done', jobEnd)

    await page.goto('/jobs')

    const table = page.locator('.jobs-grid-container')
    expect(await table.evaluate((grid) => getComputedStyle(grid).overflowY)).toBe('auto')
    await expect(page.getByTestId('jobs-legend')).toBeInViewport()
    await expect(page.getByTestId('job-row').getByRole('progressbar')).toBeVisible()
  })
})
