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
import type { Locator, Page } from '@playwright/test'
import { SLOT_MS } from './support/jobs-page-helpers.js'
import {
  cogButton,
  incoming,
  incomingBook,
  openLibraryImport,
  pauseClock,
  runUntil,
  signedIn,
  startScan,
  stubScanFolders,
  waitForScanStatus,
  REVEAL_MS,
} from './support/library-import-scan-helpers.js'

// The status palette (base.css): progress blue, success green, error red, idle grey
const BLUE = 'rgb(52, 152, 219)'
const GREEN = 'rgb(46, 204, 113)'

// A line the start of the scan showed may still be on screen when the end arrives (the page's clock is
// paused, and the server's events come in real time): the tests wait for the end's own line
const FINISHED_LINE = 'Scan of Incoming finished: 1 unmatched book'
const runningBar = (page: Page) => page.locator('[data-testid="job-bar"][data-state="running"]')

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
    await api.gotoSynced(page, '/jobs')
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
    // The job enters the Finished section: its room opens before its line shows. The clock steps from
    // the change itself, so the line is asserted right after it shows, not after the hold has passed
    await runUntil(
      page,
      api.jobEvents,
      page.getByTestId('job-change-line').filter({ hasText: FINISHED_LINE }),
    )

    await expect(page.getByTestId('job-change-line')).toHaveText(FINISHED_LINE)
    // Greyed while the line is read, in its new section (the class, not the opacity: CSS animations
    // do not follow the page clock, so a slow machine would read it half-way)
    await expect(row).toHaveClass(/jobs-row--revealing/)
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (1)'])
    const doneBar = page.locator('[data-testid="job-bar"][data-state="done"]')
    await expect(doneBar.locator('.status-bar-fill')).toHaveCSS('background-color', GREEN)
    await expect(doneBar.locator('.status-bar-fill')).toHaveCSS('width', /^[1-9]/)
    await page.clock.runFor(REVEAL_MS)
    await expect(page.getByTestId('job-change-line')).toHaveCount(0)
    await expect(row).not.toHaveClass(/jobs-row--revealing/)
  })

  test('shows no reveal when the Jobs page opens on a finished scan', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await api.jobEvents.idle()
    await waitForScanStatus(page, 'done')

    await api.gotoSynced(page, '/jobs')

    await expect(page.locator('[data-testid="job-bar"][data-state="done"]')).toBeVisible()
    await expect(page.getByTestId('job-change-line')).toHaveCount(0)
  })

  test('draws the same bar under the job in the open cog, and reveals its end', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await api.gotoSynced(page, '/jobs')
    await pauseClock(page)
    await cogButton(page).click()
    const menu = page.getByTestId('jobs-menu')

    await expect(menu.locator('[data-testid="job-bar"][data-state="running"]')).toBeVisible()

    scan.finish([incomingBook])
    await runUntil(
      page,
      api.jobEvents,
      menu.getByTestId('job-change-line').filter({ hasText: FINISHED_LINE }),
    )

    await expect(menu.getByTestId('job-change-line')).toHaveText(FINISHED_LINE)
    await page.clock.runFor(REVEAL_MS)
    await expect(menu.getByTestId('job-change-line')).toHaveCount(0)
    await expect(menu.locator('[data-testid="job-bar"][data-state="done"]')).toBeVisible()
  })

  // Every box the reveal must leave alone: the items or rows and the list holding them
  async function boxesOf(items: Locator, container: Locator) {
    const boxOf = async (target: Locator) => {
      const box = (await target.boundingBox())!
      return [box.x, box.y, box.width, box.height].map(Math.round)
    }
    return {
      container: await boxOf(container),
      items: await Promise.all((await items.all()).map(boxOf)),
    }
  }

  test('changes no size in the open cog while a job is revealed', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await api.gotoSynced(page, '/jobs')
    await pauseClock(page)
    await cogButton(page).click()
    const menu = page.getByTestId('jobs-menu')
    const measure = () =>
      boxesOf(menu.locator('.notification-item'), menu.locator('.notification-dropdown'))
    const before = await measure()

    scan.finish([incomingBook])
    await runUntil(
      page,
      api.jobEvents,
      menu.getByTestId('job-change-line').filter({ hasText: FINISHED_LINE }),
    )
    await expect(menu.getByTestId('job-change-line')).toHaveText(FINISHED_LINE)
    const during = await measure()
    await page.clock.runFor(REVEAL_MS)
    await expect(menu.getByTestId('job-change-line')).toHaveCount(0)
    const after = await measure()

    expect(during).toEqual(before)
    expect(after).toEqual(before)
  })

  test('changes no size on a Jobs page row while its line is revealed', async ({ page, api }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await api.gotoSynced(page, '/jobs')
    // The page shows the running scan before it ends: an end that reaches it in the very turn the list
    // is read is part of what the page opens on, and is no change to reveal
    await expect(runningBar(page)).toBeVisible()
    await pauseClock(page)
    scan.finish([incomingBook])
    await runUntil(
      page,
      api.jobEvents,
      page.getByTestId('job-change-line').filter({ hasText: FINISHED_LINE }),
    )
    await expect(page.getByTestId('job-change-line')).toHaveText(FINISHED_LINE)
    const measure = () => boxesOf(page.getByTestId('job-row'), page.getByTestId('jobs-frame'))
    const during = await measure()
    await page.clock.runFor(REVEAL_MS)
    await expect(page.getByTestId('job-change-line')).toHaveCount(0)

    // Once its room is open, the reveal changes no size
    expect(await measure()).toEqual(during)
  })

  test("draws the Action as a compact icon button, the size of the row's Cancel button", async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await api.gotoSynced(page, '/jobs')
    await pauseClock(page)
    const cancelBox = (await page.getByTestId('job-cancel').boundingBox())!

    scan.finish([incomingBook])
    await page.clock.runFor(SLOT_MS + REVEAL_MS)
    const actionRow = page.getByTestId('job-row')
    const actionBox = (await actionRow.getByTestId('job-action').boundingBox())!

    expect(Math.abs(actionBox.width - cancelBox.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(actionBox.height - cancelBox.height)).toBeLessThanOrEqual(1)
    expect(actionBox.width).toBeLessThanOrEqual(32)
    const icon = (await actionRow.getByTestId('job-action').locator('svg').first().boundingBox())!
    expect(icon.width).toBe(16)
  })

  test("shows the Source as the grey tag, and the Jobs table's scrollbar is always there", async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    await api.gotoSynced(page, '/jobs')

    const tag = page.getByTestId('job-row').locator('.col-source [data-testid="origin-tag"]')
    await expect(tag).toHaveText('This browser')
    await expect(tag).toHaveCSS('border-radius', '999px')
    // Permanent, even with one job: the user always sees whether there is more below
    const table = page.getByTestId('jobs-table')
    await expect(table).toHaveCSS('overflow-y', 'scroll')
    await expect(table).toHaveCSS('scrollbar-gutter', 'stable')
    expect(
      await table.evaluate((grid) => (grid as HTMLElement).offsetWidth - grid.clientWidth),
    ).toBeGreaterThan(0)
  })

  test('has no legend in the cog, only the bars', async ({ page, api }) => {
    await page.clock.install()
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await api.gotoSynced(page, '/jobs')
    await pauseClock(page)
    await cogButton(page).click()
    const menu = page.getByTestId('jobs-menu')

    await expect(menu.locator('[data-testid="job-bar"][data-state="running"]')).toBeVisible()
    await expect(menu.getByTestId('jobs-legend')).toHaveCount(0)
    await expect(page.getByTestId('jobs-legend')).toHaveCount(1)
  })
})
