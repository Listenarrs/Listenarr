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
import type { Locator } from '@playwright/test'
import { expect, test } from '../support/test.js'
import {
  cogButton,
  historyLines,
  incoming,
  incomingBook,
  openHistory,
  openLibraryImport,
  queueScanBehindArchive,
  signedIn,
  stubScanFolders,
  waitingModal,
  tipOf,
  expectTipWhole,
} from './support/library-import-scan-helpers.js'

// What a keyboard and a screen reader find on the pages of the scans: the Jobs table as a table, the
// state of each job in words, a button that waits saying why, the cog as a disclosure, the question of
// a waiting scan asked where the answer is, and text readable on the dark panels.

// The WCAG contrast of the text of an element against the first opaque background behind it
async function contrastOf(element: Locator): Promise<number> {
  return element.evaluate((node) => {
    const parse = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number)
    const luminance = ([red, green, blue]: number[]) => {
      const [r, g, b] = [red, green, blue].map((channel) => {
        const unit = channel! / 255
        return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const text = parse(getComputedStyle(node).color)
    // The backgrounds behind the text, from the nearest to the first opaque one, laid over each other
    const layers: number[][] = []
    for (
      let behind: HTMLElement | null = node as HTMLElement;
      behind;
      behind = behind.parentElement
    ) {
      const layer = parse(getComputedStyle(behind).backgroundColor)
      const alpha = layer[3] ?? 1
      if (alpha > 0) layers.push(layer)
      if (alpha === 1) break
    }
    const background = layers.reverse().reduce(
      (under, layer) => {
        const alpha = layer[3] ?? 1
        return under.map((channel, at) => layer[at]! * alpha + channel * (1 - alpha))
      },
      [255, 255, 255],
    )
    const lighter = Math.max(luminance(text), luminance(background))
    const darker = Math.min(luminance(text), luminance(background))
    return (lighter + 0.05) / (darker + 0.05)
  })
}

test.describe('accessibility of the scan pages (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubAccount(signedIn)
  })

  test('the Jobs table is a table, each job saying its state in words', async ({ page, api }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'running', { startedElsewhere: true })
    await api.gotoSynced(page, '/jobs')

    const table = page.getByRole('table', { name: 'Jobs' })
    await expect(table).toBeVisible()
    await expect(table.getByRole('columnheader', { name: 'Action' })).toHaveCount(1)
    await expect(table.getByRole('columnheader', { name: 'Job' })).toHaveCount(1)
    const row = table.getByRole('row').filter({ hasText: 'Scanning Incoming' })
    await expect(row.getByRole('cell').first()).toBeAttached()
    await expect(row.getByTestId('job-state')).toHaveText('Running')
    // A bar is a picture, never read
    await expect(row.getByTestId('job-bar')).toHaveAttribute('aria-hidden', 'true')
    await expect(row.getByRole('progressbar')).toHaveCount(0)
  })

  test('a button that waits says why to the keyboard: the Tab reaches it, named by the reason', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'old', { startedElsewhere: true })
    scan.finish([incomingBook])
    await api.gotoSynced(page, '/jobs')
    await expect(page.getByTestId('job-row')).toContainText('finished')
    scan.expire()
    await expect(page.getByTestId('job-row').getByTestId('job-action')).toBeDisabled()
    // The reason is a tooltip text hidden from assistive technology, not a title read a second time
    const wrap = page.getByTestId('job-row').locator('.job-action-wrap')
    const reason = await (await tipOf(wrap)).textContent()
    expect(reason).toMatch(/^Stale result/)
    await expect(wrap).not.toHaveAttribute('title', /.+/)
    const jobTitle = await page
      .getByTestId('job-row')
      .locator('.title-link, .title-text')
      .first()
      .textContent()

    // From the top of the page, the Tab goes through the page's controls to the reason
    await page.locator('body').click({ position: { x: 0, y: 0 } })
    for (let tabs = 0; tabs < 60; tabs++) {
      await page.keyboard.press('Tab')
      if (await page.locator('.job-action-wrap:focus').count()) break
    }

    await expect(page.locator('.job-action-wrap:focus')).toHaveAccessibleName(
      `See job results ${jobTitle}, unavailable: ${reason}`,
    )
  })

  // The tooltip is not cut by the grid's cells and scroll area, even for the first row
  test('the tooltip of a button that waits is whole on the Jobs page, in its first row', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'old', { startedElsewhere: true })
    scan.finish([incomingBook])
    await api.gotoSynced(page, '/jobs')
    await expect(page.getByTestId('job-row')).toContainText('finished')
    scan.expire()
    await expect(page.getByTestId('job-row').getByTestId('job-action')).toBeDisabled()

    await expectTipWhole(page, page.getByTestId('job-row').locator('.job-action-wrap'))
  })

  test('the cog is a disclosure: Escape closes it and gives the focus back to its button', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'running', { startedElsewhere: true })
    await api.gotoSynced(page, '/jobs')
    const cog = cogButton(page)

    await cog.click()
    await expect(cog).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('menu')).toHaveCount(0)
    const dropdown = page.locator('.notification-dropdown')
    await expect(cog).toHaveAttribute('aria-controls', (await dropdown.getAttribute('id'))!)
    await page.getByRole('link', { name: 'View jobs' }).focus()

    await page.keyboard.press('Escape')

    await expect(dropdown).toHaveCount(0)
    await expect(cog).toHaveAttribute('aria-expanded', 'false')
    await expect(cog).toBeFocused()
  })

  test('the question of a waiting scan starts on its answer: Queue my scan has the focus', async ({
    page,
    api,
  }) => {
    await queueScanBehindArchive(page, api)

    await expect(waitingModal(page)).toBeVisible()
    await expect(page.getByTestId('waiting-decide')).toBeFocused()
  })

  test('the time of a scan in the history is readable on its panel', async ({ page, api }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
      startedElsewhere: true,
    })
    scan.finish([incomingBook])
    await openLibraryImport(page, api)
    await openHistory(page)
    await expect(historyLines(page)).toHaveCount(1)

    const contrast = await contrastOf(page.locator('.scan-history-time').first())

    expect(contrast).toBeGreaterThanOrEqual(4.5)
  })
})
