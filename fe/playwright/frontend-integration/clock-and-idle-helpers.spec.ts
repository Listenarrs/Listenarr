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
import { expect, test } from '../support/test.js'
import {
  NO_SERVER,
  heldFolderList,
  openLibraryImport,
  pauseClock,
  runClockUntil,
  signedIn,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

const QUERIES_URL = '/api/v1/job-events/queries'
const isAQuery = (request: { url(): string }) => request.url().includes('/job-events/queries')

// A request of the page to the job event service that the test answers when it wishes
async function askAndHold(page: Page) {
  const answer = heldFolderList()
  await page.route(`**${QUERIES_URL}`, async (route) => {
    await answer.held
    await route.fallback()
  })
  const sent = page.waitForRequest(isAQuery)
  void page
    .evaluate(
      (url) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'list' }),
        }),
      QUERIES_URL,
    )
    .catch(() => undefined)
  await sent
  return answer
}

// The order things happen in, so that "not idle yet" is not a guess about how long to wait: the test
// goes through the browser once (real time passes, the server's wait would have ended if it could) and
// then lets go; idle must come after the letting go
async function idleComesOnlyAfter(
  api: { jobEvents: { idle(): Promise<void> } },
  page: Page,
  letGo: () => void,
) {
  const order: string[] = []
  const idle = api.jobEvents.idle().then(() => order.push('idle'))
  await page.evaluate(() => undefined)
  order.push('let go')
  letGo()
  await idle
  return order
}

// The helpers that move the page clock and wait for the test's server
test.describe('the helpers of the specs that move the page clock', () => {
  test.beforeEach(async ({ api }) => {
    await api.stubAccount(signedIn)
  })

  test('runClockUntil gives up after its cap of page time, naming what it waited for', async ({
    page,
  }) => {
    await page.clock.install()
    await page.goto('/jobs')
    await pauseClock(page)

    const failure = runClockUntil(page, NO_SERVER, () => false, 5_000, 'a thing that never comes')

    await expect(failure).rejects.toThrow(/a thing that never comes.*after 24 steps of 5000 ms/)
  })

  test('the server is not idle while a request of the page to it has no answer', async ({
    page,
    api,
  }) => {
    await api.stubJobEventServer()
    await api.gotoSynced(page, '/jobs')
    const answer = await askAndHold(page)

    expect(await idleComesOnlyAfter(api, page, answer.release)).toEqual(['let go', 'idle'])
  })

  test('a start the test holds back counts as a held answer: the server is idle meanwhile', async ({
    page,
    api,
  }) => {
    const start = heldFolderList()
    await stubScanFolders(api)
    await api.stubLibraryImportScanJob(1, 'held', { holdStartUntil: start.held })
    await openLibraryImport(page, api)
    const sent = page.waitForRequest((request) => request.url().includes('/job-events/commands'))
    await page.getByTestId('scan-button').click()
    await sent

    // A bound only for the failure (the page itself gives the request up after 10 s): idle answers at once
    let gaveUp: ReturnType<typeof setTimeout>
    const waitedTooLong = new Promise<never>((_, reject) => {
      gaveUp = setTimeout(() => reject(new Error('idle waits for a start held on purpose')), 5_000)
    })
    await Promise.race([api.jobEvents.idle(), waitedTooLong]).finally(() => clearTimeout(gaveUp))
    start.release()
  })

  test('a held request the page gave up leaves no hold behind to mask the next open request', async ({
    page,
    api,
  }) => {
    const start = heldFolderList()
    await stubScanFolders(api)
    await api.stubLibraryImportScanJob(1, 'held', { holdStartUntil: start.held })
    await openLibraryImport(page, api)
    const sent = page.waitForRequest((request) => request.url().includes('/job-events/commands'))
    await page.getByTestId('scan-button').click()
    await sent
    // The page goes away: its request for the held start is given up, the hold is still there
    await api.gotoSynced(page, '/jobs')
    await api.jobEvents.idle()
    const answer = await askAndHold(page)

    expect(await idleComesOnlyAfter(api, page, answer.release)).toEqual(['let go', 'idle'])
    start.release()
  })

  test('a page that closes with a request open no longer holds the server up', async ({
    page,
    api,
    context,
  }) => {
    await api.stubJobEventServer()
    await api.gotoSynced(page, '/jobs')
    const other = await context.newPage()
    await api.connectPage(other)
    await other.goto('/jobs')
    await askAndHold(other)

    await other.close()

    await api.jobEvents.idle()
  })

  test("pauseClock tries again when the pause is in the page's past, and gives up when it never is not", async () => {
    let pauses = 0
    const fake = (refuse: () => Error | null) =>
      ({
        evaluate: async () => 0,
        clock: {
          pauseAt: async () => {
            pauses++
            const error = refuse()
            if (error) throw error
          },
        },
      }) as unknown as Page

    await pauseClock(fake(() => (pauses < 3 ? new Error('Time is in the past') : null)))
    expect(pauses).toBe(3)

    pauses = 0
    await expect(pauseClock(fake(() => new Error('Time is in the past')))).rejects.toThrow(/past/)
    expect(pauses).toBe(20)

    pauses = 0
    await expect(pauseClock(fake(() => new Error('the page is closed')))).rejects.toThrow(/closed/)
    expect(pauses).toBe(1)
  })
})
