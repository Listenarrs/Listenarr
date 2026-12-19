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
import type { ApiStubs } from '../support/api-stubs.js'
import {
  incoming,
  incomingBook,
  jobEnd,
  openLibraryImport,
  pauseClock,
  runUntil,
  signedIn,
  startScan,
  stubScanFolders,
  waitForScanStatus,
} from './support/library-import-scan-helpers.js'
import { MANY_JOBS, serverJobs, settledBox, SLOT_MS } from './support/jobs-page-helpers.js'

// The reveal of a job changing state: its line stays readable for 300 ms, then fades over 200 ms
const REVEAL_MS = 500

test.describe('the Jobs table: its fixed frame, footer, rooms and columns (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await stubScanFolders(api)
    await api.stubAccount(signedIn)
  })

  test('keeps the table one height, scrolling inside it under a header and section titles that stay', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    await api.gotoSynced(page, '/jobs')
    const table = page.getByTestId('jobs-table')
    const frame = page.getByTestId('jobs-frame')
    const empty = await settledBox(frame)

    // Many jobs, as the server lists them
    await serverJobs(api, MANY_JOBS, 0)
    await api.gotoSynced(page, '/jobs')
    await expect(page.getByTestId('job-row')).toHaveCount(MANY_JOBS)

    const manyJobs = await settledBox(frame)
    expect(manyJobs.height).toBe(empty.height)
    expect(manyJobs.y).toBe(empty.y)
    expect(await table.evaluate((grid) => grid.scrollHeight > grid.clientHeight)).toBe(true)
    // The footer, with the count and the legend, stays in view under the table
    await expect(page.getByTestId('jobs-footer')).toBeInViewport()
    await expect(page.getByTestId('jobs-legend')).toBeInViewport()
    await expect(page.getByTestId('jobs-count')).toHaveText(`${MANY_JOBS} jobs`)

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
    expect(header.y).toBeCloseTo(tableTop, 0)
    const lastTitle = (await page.getByTestId('jobs-section').last().boundingBox())!
    expect(lastTitle.y).toBeCloseTo(header.y + header.height, 0)
  })

  test('keeps the card list in the same frame on a phone, the legend in view', async ({
    page,
    api,
  }) => {
    await page.setViewportSize({ width: 390, height: 780 })
    await page.clock.install()
    await openLibraryImport(page, api)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await startScan(page, api, 'scan-a')
    scan.finish([])
    await waitForScanStatus(page, 'done', jobEnd)

    await api.gotoSynced(page, '/jobs')

    const table = page.getByTestId('jobs-table')
    expect(await table.evaluate((grid) => getComputedStyle(grid).overflowY)).toBe('scroll')
    await expect(page.getByTestId('jobs-legend')).toBeInViewport()
    await expect(page.getByTestId('job-row').getByRole('progressbar')).toBeVisible()
  })

  // The Jobs page, freshly mounted: the first time a page load, then by leaving it and coming back in
  // the app (the page asks the server again as it mounts), which costs a fraction of a load
  async function showJobsPage(page: Page, api: ApiStubs) {
    if (page.url().includes('/jobs')) {
      await page.evaluate(() => {
        history.pushState({}, '', '/activity')
        window.dispatchEvent(new PopStateEvent('popstate'))
      })
      await expect(page.getByTestId('jobs-frame')).toHaveCount(0)
      await page.evaluate(() => {
        history.pushState({}, '', '/jobs')
        window.dispatchEvent(new PopStateEvent('popstate'))
      })
    } else await api.gotoSynced(page, '/jobs')
  }

  // The frame's box and the footer's place, measured on the Jobs page in each of its states
  async function measureJobsPage(page: Page, api: ApiStubs) {
    await showJobsPage(page, api)
    await expect(page.getByTestId('jobs-frame')).toBeVisible()
    const frame = await settledBox(page.getByTestId('jobs-frame'))
    const footer = await settledBox(page.getByTestId('jobs-footer'))
    const legend = await settledBox(page.getByTestId('jobs-legend'))
    const page_ = await page.evaluate(() => ({
      windowHeight: window.innerHeight,
      documentHeight: document.documentElement.scrollHeight,
    }))
    return {
      height: frame.height,
      top: frame.y,
      bottom: frame.y + frame.height,
      footerTop: footer.y,
      legendTop: legend.y,
      ...page_,
    }
  }

  // The page's padding under the frame (1em of the list page)
  const PAGE_PADDING = 16
  const SEVERAL_PX = 4
  const MANY_MORE_JOBS = 18

  for (const viewport of [
    { name: 'desktop 900 px high', size: { width: 1280, height: 900 } },
    { name: 'desktop 700 px high', size: { width: 1280, height: 700 } },
    { name: 'phone', size: { width: 390, height: 780 } },
  ]) {
    test(`fills the page's height with one frame whatever the jobs and sections, ${viewport.name}`, async ({
      page,
      api,
    }) => {
      // Four page loads with up to 32 jobs each: about 3 s here, ten times that on the shared runner
      test.slow()
      await page.setViewportSize(viewport.size)
      await page.clock.install()
      await openLibraryImport(page, api)
      const measures: Record<string, Awaited<ReturnType<typeof measureJobsPage>>> = {}

      measures['no job'] = await measureJobsPage(page, api)
      await serverJobs(api, 0, 1)
      measures['in progress only'] = await measureJobsPage(page, api)
      await api
        .stubLibraryImportScanJob(incoming.id, 'listed-finished', {
          startedElsewhere: true,
        })
        .then((scan) => scan.finish([]))
      measures['in progress and finished'] = await measureJobsPage(page, api)
      await serverJobs(api, MANY_JOBS + MANY_MORE_JOBS, 0, 100)
      measures['thirty jobs'] = await measureJobsPage(page, api)
      // Every state really was loaded: 1 running, 1 finished, and 30 more
      await expect(page.getByTestId('jobs-count')).toHaveText('32 jobs')

      // The same frame, the same footer, whatever the jobs
      const states = Object.keys(measures)
      for (const key of ['height', 'top', 'footerTop', 'legendTop'] as const)
        expect(states.map((state) => measures[state][key])).toEqual(
          states.map(() => measures['no job'][key]),
        )
      // It runs down to the bottom of the page's content, and the page itself does not scroll
      const { bottom, windowHeight, documentHeight } = measures['thirty jobs']
      expect(Math.abs(bottom - (windowHeight - PAGE_PADDING))).toBeLessThanOrEqual(SEVERAL_PX)
      expect(documentHeight).toBeLessThanOrEqual(windowHeight)
    })
  }

  test('follows the window: the frame is taller in a taller window', async ({ page, api }) => {
    await page.clock.install()
    await openLibraryImport(page, api)
    await page.setViewportSize({ width: 1280, height: 700 })
    const small = await measureJobsPage(page, api)

    await page.setViewportSize({ width: 1280, height: 900 })

    await expect
      .poll(async () => (await page.getByTestId('jobs-frame').boundingBox())!.height)
      .toBeCloseTo(small.height + 200, -1)
  })

  // A job the server lists appears while the Jobs page is open: its room opens, empty, before the reveal
  async function openJobsWithOneFinished(page: Page, api: ApiStubs) {
    await page.clock.install()
    await serverJobs(api, 1, 0)
    await api.gotoSynced(page, '/jobs')
    await expect(page.getByTestId('job-row')).toHaveCount(1)
    await pauseClock(page)
    // The table as each batch of changes leaves it: the rows present, and the classes of the new one
    await page.evaluate(() => {
      const frames: string[] = []
      const table = document.querySelector('[data-testid="jobs-table"]')!
      const snapshot = () =>
        frames.push(
          [...table.querySelectorAll('[data-job-id], [data-testid="job-row-leaving"]')]
            .map(
              (row) =>
                `${row.getAttribute('data-job-id') ?? 'leaving'}:${row.className.includes('entering') ? 'entering' : 'plain'}`,
            )
            .join(' '),
        )
      ;(window as unknown as { frames: string[] }).frames = frames
      new MutationObserver(snapshot).observe(table, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
      })
      snapshot()
    })
  }

  test('opens an empty room, sliding the rows below, before it reveals a job that appears', async ({
    page,
    api,
  }) => {
    await openJobsWithOneFinished(page, api)
    const finishedRow = page.getByTestId('job-row')
    const below = (await finishedRow.boundingBox())!.y

    await serverJobs(api, 0, 1, 50)
    const entering = page.locator('.jobs-row--entering')
    await runUntil(page, entering)

    await expect(entering).toHaveCount(1)
    // Empty: nothing of the job, no reveal yet
    await expect(entering.locator('> *').first()).toBeHidden()
    await expect(page.getByTestId('job-change-line')).toHaveCount(0)
    // Its room opens over the slot: sampled at the start, half-way and the end of the animation
    const heights = await entering.evaluate((row, slotMs) => {
      const room = row.getAnimations().find((animation) => 'animationName' in animation)!
      return [0, slotMs / 2, slotMs].map((time) => {
        room.pause()
        room.currentTime = time
        return row.getBoundingClientRect().height
      })
    }, SLOT_MS)
    expect(heights[0]).toBeLessThan(2)
    expect(heights[1]).toBeGreaterThan(heights[0])
    expect(heights[2]).toBeGreaterThan(heights[1])
    // The rows below were pushed down by it, they did not jump
    expect((await finishedRow.last().boundingBox())!.y).toBeGreaterThan(below)

    await page.clock.runFor(SLOT_MS)
    await expect(entering).toHaveCount(0)
    await expect(page.getByTestId('job-change-line')).toHaveCount(1)
    await page.clock.runFor(REVEAL_MS)
    await expect(page.getByTestId('job-change-line')).toHaveCount(0)

    // No row ever vanished and came back: the finished job is in every frame
    const frames = await page.evaluate(() => (window as unknown as { frames: string[] }).frames)
    expect(frames.every((frame) => frame.includes('started-elsewhere-listed-0'))).toBe(true)
  })

  test('opens and closes nothing when the system asks for less motion, the reveal still playing', async ({
    page,
    api,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openJobsWithOneFinished(page, api)

    await serverJobs(api, 0, 1, 50)
    await runUntil(page, page.getByTestId('job-row').nth(1))

    await expect(page.getByTestId('job-change-line')).toHaveCount(1)
    const frames = await page.evaluate(() => (window as unknown as { frames: string[] }).frames)
    expect(frames.some((frame) => frame.includes('entering'))).toBe(false)
  })

  test('puts the legend in the table footer with the count, and names the waiting violet', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await serverJobs(api, 1, 0)
    await api.gotoSynced(page, '/jobs')

    const footer = page.getByTestId('jobs-footer')
    await expect(footer.getByTestId('jobs-count')).toHaveText('1 job')
    await expect(footer.getByTestId('jobs-legend')).toBeVisible()
    const frame = (await page.getByTestId('jobs-frame').boundingBox())!
    const footerBox = (await footer.boundingBox())!
    // Inside the frame, at its bottom
    expect(footerBox.y + footerBox.height).toBeLessThanOrEqual(frame.y + frame.height + 1)
    expect(footerBox.y).toBeGreaterThan(frame.y)
  })

  for (const viewport of [
    { name: 'wide', size: { width: 1920, height: 1080 } },
    { name: '1280 px', size: { width: 1280, height: 720 } },
  ]) {
    test(`gives the room to Details, the short columns fitting their content, at ${viewport.name}`, async ({
      page,
      api,
    }) => {
      await page.setViewportSize(viewport.size)
      await page.clock.install()
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
      await openLibraryImport(page, api)
      await startScan(page, api, 'scan-a')
      scan.finish([incomingBook])
      await waitForScanStatus(page, 'done', jobEnd)
      await api.gotoSynced(page, '/jobs')
      await expect(page.getByTestId('job-row')).toHaveCount(1)

      const widths = await page.evaluate(() => {
        const row = document.querySelector('[data-testid="job-row"]')!
        const width = (selector: string, parent: Element) =>
          parent.querySelector(selector)!.getBoundingClientRect().width
        const header = document.querySelector('.jobs-header')!
        // What each short column holds: its widest child, and whether it stays inside the cell
        const content = (column: string) => {
          const cell = row.querySelector(`.col-${column}`)!
          const cellBox = cell.getBoundingClientRect()
          const children = [...cell.children].map((child) => child.getBoundingClientRect())
          const textWidth = (() => {
            const range = document.createRange()
            range.selectNodeContents(cell)
            return range.getBoundingClientRect().width
          })()
          return {
            cell: cellBox.width,
            content: Math.max(textWidth, ...children.map((box) => box.width)),
            inside: children.every((box) => box.right <= cellBox.right + 1),
            headerWidth: width(`.col-${column}`, header),
          }
        }
        return {
          title: width('.col-title', row),
          details: width('.col-details', row),
          description: width('.col-description', row),
          source: content('source'),
          started: content('started'),
          finished: content('finished'),
        }
      })

      // Details is the widest column
      expect(widths.details).toBeGreaterThan(widths.description)
      expect(widths.details).toBeGreaterThan(widths.title)
      // The short ones fit their content, with a small padding, and the header lines up with the rows
      const PADDING = 40
      // The Source column holds the widest of its tags ("Another browser", about 105 px) and the cell's padding
      const WIDEST_SOURCE_CELL = 136
      expect(widths.source.cell).toBeLessThanOrEqual(WIDEST_SOURCE_CELL)
      expect(widths.started.cell).toBeLessThanOrEqual(widths.started.content + PADDING)
      expect(widths.finished.cell).toBeLessThanOrEqual(widths.finished.content + PADDING)
      for (const column of [widths.source, widths.started, widths.finished]) {
        expect(column.inside).toBe(true)
        expect(column.headerWidth).toBeCloseTo(column.cell, 0)
      }
    })
  }
})
