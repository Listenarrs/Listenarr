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
import { routeJobEventHub } from './support/job-event-hub.js'
import { pauseClock, runClockUntil, signedIn } from './support/library-import-scan-helpers.js'

// What the page heard of the job events, through the SignalR client the app exposes
async function listenToJobEvents(page: Page) {
  await page.evaluate(() => {
    const heard: Array<[string, unknown]> = []
    ;(window as unknown as { heardJobEvents: typeof heard }).heardJobEvents = heard
    ;(
      window as unknown as {
        signalRService: { onJobEvent(callback: (name: string, event: unknown) => void): void }
      }
    ).signalRService.onJobEvent((name, event) => heard.push([name, event]))
  })
}

// This spec has no job event server: nothing to wait for before the clock moves
const NO_SERVER = { idle: async () => undefined }

const heardJobEvents = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { heardJobEvents: Array<[string, unknown]> }).heardJobEvents,
  )

test.describe('the stubbed job event hub (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await api.stubAccount(signedIn)
  })

  test('connects the app to its hubs as a SignalR server does, and sends it job events', async ({
    page,
  }) => {
    const hub = await routeJobEventHub(page)

    await page.goto('/jobs')
    await expect.poll(() => hub.connections()).toBeGreaterThan(0)
    await listenToJobEvents(page)
    const envelope = { jobType: 'UnmatchedScan', eventId: '1-0', payload: { status: 'Queued' } }
    await hub.push('UnmatchedScanJobChanged', envelope)

    await expect.poll(() => heardJobEvents(page)).toEqual([['UnmatchedScanJobChanged', envelope]])
  })

  test('sends an event to every page that is routed, each with its own hub', async ({
    page,
    context,
  }) => {
    const hubA = await routeJobEventHub(page)
    await page.goto('/jobs')
    const pageB = await context.newPage()
    const hubB = await routeJobEventHub(pageB)
    await pageB.goto('/jobs')
    await expect.poll(() => hubA.connections()).toBeGreaterThan(0)
    await expect.poll(() => hubB.connections()).toBeGreaterThan(0)
    await listenToJobEvents(page)
    await listenToJobEvents(pageB)

    await hubA.push('JobEventsOverflow', { jobType: 'UnmatchedScan' })

    await expect.poll(() => heardJobEvents(page)).toHaveLength(1)
    expect(await heardJobEvents(pageB)).toHaveLength(0)
  })

  // The app connects again after its reconnection delay, which the page's clock moves
  test('drops the connection, and the app connects again', async ({ page }) => {
    await page.clock.install()
    const hub = await routeJobEventHub(page)
    await page.goto('/jobs')
    await expect.poll(() => hub.connections()).toBeGreaterThan(0)
    const connectionsBefore = hub.totalConnections()
    await pauseClock(page)

    await hub.drop()
    await runClockUntil(page, NO_SERVER, () => hub.totalConnections() > connectionsBefore)

    await expect.poll(() => hub.connections()).toBeGreaterThan(0)
  })
})
