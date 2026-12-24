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
  incoming,
  incomingBook,
  pauseClock,
  openLibraryImport,
  runClockUntil,
  startScan,
  syncStatus,
  stubScanFolders,
  setTabHidden,
} from './support/library-import-scan-helpers.js'

// A tab that misses what the server does catches up from the server: the events it missed in one
// query, a lost last event through the periodic check, a resync when it cannot replay, the red message
// when it cannot even resync. The tab misses events when its hub is muted (the server sends it none).
// The tab's own timers are moved with its clock.
const LATEST_CHECK_INTERVAL_MS = 30_000
const RESYNC_FIRST_DELAY_MS = 2_000
const RESYNC_SECOND_DELAY_MS = 4_000
const RESYNC_THIRD_DELAY_MS = 8_000
const RESYNC_FOURTH_DELAY_MS = 16_000
const RESYNC_MAX_TRIES = 5
const REPLAY_LIMIT_FOR_TESTS = 2

// The replays that asked for a gap between two events (not the one a tab asks for after its last event
// when it connects)
const gapReplays = (api: ApiStubs) =>
  api
    .calls('replayJobEvents')
    .filter(({ request }) =>
      (request.body.payload.ranges as Array<{ until?: string }>).some((range) => !!range.until),
    )

const scanRows = (page: Page) => page.getByTestId('job-row')

// A scan the server already holds, finished, so the tab opened next has an event to count from
async function stubHeldScan(api: ApiStubs, name: string) {
  const scan = await api.stubLibraryImportScanJob(incoming.id, name, { startedElsewhere: true })
  scan.finish([incomingBook])
  return scan
}

// A tab of the page's browser on the Jobs page, synced, and shown (a hidden tab does not check)
async function openJobsTab(page: Page, api: ApiStubs, { clock = false } = {}) {
  const tab = await page.context().newPage()
  if (clock) await tab.clock.install()
  await api.gotoSynced(tab, '/jobs')
  await tab.bringToFront()
  return tab
}

test.describe('a tab that misses the events of the server (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('catches up with the events it missed in one query', async ({ page, api }) => {
    await stubHeldScan(api, 'before')
    await api.gotoSynced(page, '/jobs')
    await expect(scanRows(page)).toHaveCount(1)
    api.jobEvents.mute(api.hubOf(page))
    const eventsBefore = api.jobEvents.eventCount

    const second = await stubHeldScan(api, 'second')
    const third = await api.stubLibraryImportScanJob(2, 'third', { startedElsewhere: true })
    // What happened while the tab missed the events (the scans' starts and one end), sent before the hub is back
    await expect.poll(() => api.jobEvents.eventCount).toBe(eventsBefore + 3)
    api.jobEvents.unmute(api.hubOf(page))
    third.finish([incomingBook])
    second.run()

    // The tab saw a later event than it expected: it asks for what is between, once
    await expect(scanRows(page)).toHaveCount(3)
    expect(gapReplays(api)).toHaveLength(1)
  })

  // No event yet in the server's boot: the tab has no id to replay from, and says nothing was missed when
  // the server is as quiet as it was, instead of fetching everything at every time it is shown
  test('does not fetch the scans again each time the tab is shown while the server stays quiet', async ({
    page,
    api,
  }) => {
    await api.gotoSynced(page, '/jobs')
    const fetched = api.calls('getLibraryImportScanJobs').length

    for (let shown = 0; shown < 5; shown++) {
      await setTabHidden(page, true)
      await setTabHidden(page, false)
      await api.jobEvents.idle()
    }

    expect(api.calls('getLibraryImportScanJobs')).toHaveLength(fetched)
    await expect(page.locator('.job-events-sync-banner')).toHaveCount(0)
  })

  test('finds the end of a scan whose last event it missed, at the periodic check', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'running', {
      startedElsewhere: true,
    })
    const tab = await openJobsTab(page, api, { clock: true })
    await expect(scanRows(tab)).toContainText('Scanning Incoming')
    api.jobEvents.mute(api.hubOf(tab))

    // The end is the last event: no later event shows the tab a gap
    const eventsBefore = api.jobEvents.eventCount
    const replayedBefore = api.calls('replayJobEvents').length
    scan.finish([incomingBook])
    await expect.poll(() => api.jobEvents.eventCount).toBe(eventsBefore + 1)
    api.jobEvents.unmute(api.hubOf(tab))
    await tab.clock.runFor(LATEST_CHECK_INTERVAL_MS)

    await expect(scanRows(tab)).toContainText('Scan of Incoming finished')
    // After its last event, as no gap shows: one open range
    expect(api.calls('replayJobEvents').length).toBeGreaterThan(replayedBefore)
  })

  // The e2e scenario with no SignalR: the tab started the scan itself, and learns its end only from the server
  test('shows the results of its own scan when the end reaches it at the periodic check', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'own')
    await openLibraryImport(page, api)
    api.jobEvents.mute(api.hubOf(page))
    await startScan(page, api, 'own')

    // The tab was synced before the server's first event: it has no id to replay from, so it fetches all
    const listed = api.calls('getLibraryImportScanJobs').length
    scan.finish([incomingBook])
    await runClockUntil(
      page,
      api.jobEvents,
      () => api.calls('getLibraryImportScanJobs').length > listed,
      500,
    )

    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await expect(page.locator('[data-scan-status="done"]').first()).toBeAttached()
  })

  test('fetches everything again when it missed more events than the server replays', async ({
    page,
    api,
  }) => {
    api.jobEvents.eventReplayLimit = REPLAY_LIMIT_FOR_TESTS
    await stubHeldScan(api, 'before')
    await api.gotoSynced(page, '/jobs')
    await expect(scanRows(page)).toHaveCount(1)
    const listed = api.calls('getLibraryImportScanJobs').length
    api.jobEvents.mute(api.hubOf(page))

    const missed = await api.stubLibraryImportScanJob(incoming.id, 'missed', {
      startedElsewhere: true,
    })
    missed.finish([incomingBook])
    missed.replace('replacement')
    const last = await api.stubLibraryImportScanJob(2, 'last', { startedElsewhere: true })
    api.jobEvents.unmute(api.hubOf(page))
    last.finish([incomingBook])

    await expect.poll(() => api.calls('getLibraryImportScanJobs').length).toBeGreaterThan(listed)
    expect(gapReplays(api)).toHaveLength(0)
    await expect(scanRows(page)).toHaveCount(2)
  })

  test('fetches everything again when the server refuses the replay', async ({ page, api }) => {
    await stubHeldScan(api, 'before')
    await api.gotoSynced(page, '/jobs')
    await expect(scanRows(page)).toHaveCount(1)
    const listed = api.calls('getLibraryImportScanJobs').length
    const missedFrom = api.jobEvents.eventCount
    api.jobEvents.mute(api.hubOf(page))
    await stubHeldScan(api, 'missed')
    // The server lost what the tab missed: it cannot replay it
    api.jobEvents.loseEvents(missedFrom)
    api.jobEvents.unmute(api.hubOf(page))
    const last = await api.stubLibraryImportScanJob(2, 'last', { startedElsewhere: true })
    last.finish([incomingBook])

    await expect.poll(() => gapReplays(api).length).toBe(1)
    await expect.poll(() => api.calls('getLibraryImportScanJobs').length).toBeGreaterThan(listed)
    await expect(scanRows(page)).toHaveCount(3)
  })

  // The restart takes a while to be heard: each tab connects again after its own delay, which its clock
  // moves
  test('resyncs both tabs when the server restarts', async ({ page, api }) => {
    await stubHeldScan(api, 'before')
    await page.clock.install()
    await api.gotoSynced(page, '/jobs')
    const otherTab = await openJobsTab(page, api, { clock: true })
    await expect(scanRows(page)).toHaveCount(1)
    await expect(scanRows(otherTab)).toHaveCount(1)
    const tabs = [page, otherTab].map((tab) => ({
      tab,
      hub: api.hubOf(tab),
      before: api.hubOf(tab).totalConnections(),
    }))
    for (const { tab } of tabs) await pauseClock(tab)

    await api.jobEvents.restart()
    for (const { tab, hub, before } of tabs)
      await runClockUntil(tab, api.jobEvents, () => hub.totalConnections() > before)
    // Reconnected: their catch-up and resync run on the page clocks too, so they run again
    for (const { tab } of tabs) await tab.clock.resume()

    await api.jobEvents.idle()
    await expect(scanRows(page)).toHaveCount(0)
    await api.jobEvents.idle()
    await expect(scanRows(otherTab)).toHaveCount(0)
  })

  test.describe('when the list keeps failing', () => {
    // The red banner: its message is the alert, its tries a status and its button sit beside it
    const banner = (tab: Page) =>
      tab.locator('.job-events-sync-banner').filter({
        has: tab.getByRole('alert').filter({ hasText: "Couldn't sync jobs" }),
      })

    test('tries again with growing delays, then says so in red, until the list answers', async ({
      page,
      api,
    }) => {
      await stubHeldScan(api, 'before')
      const tab = await openJobsTab(page, api, { clock: true })
      await expect(scanRows(tab)).toHaveCount(1)
      api.jobEvents.listFailing = true
      const tries = () => api.calls('getLibraryImportScanJobsRefused').length

      // Only the test moves the tab's clock from here, so each delay is measured exactly
      await pauseClock(tab)

      // A restart makes the tab resync, and the list refuses
      await api.jobEvents.restart()
      await runClockUntil(tab, api.jobEvents, () => tries() >= 1)
      // The next try comes after the first delay, and the one after it after a longer one. The tab arms
      // its timer once it handled the refusal, a moment after the stub noted it: the clock moves only
      // when the page says it waits for the next try (the stub noting it is not that)
      const waitsForTry = (attempt: number) => async () => {
        const { trying } = await syncStatus(tab)
        return trying?.attempt === attempt && trying.nextTryAt !== null
      }
      const attemptOf = async () => (await syncStatus(tab)).trying?.attempt
      for (const [delay, triesBefore] of [
        [RESYNC_FIRST_DELAY_MS, 1],
        [RESYNC_SECOND_DELAY_MS, 2],
      ]) {
        await expect.poll(waitsForTry(triesBefore)).toBe(true)
        // Up to the page's own due time: the step of the clock that saw the refusal may have run past the
        // moment the page armed its timer, so the try is due within `delay` of now, not `delay` from now
        const dueAt = (await syncStatus(tab)).trying!.nextTryAt!
        const now = await tab.evaluate(() => Date.now())
        expect(dueAt - now).toBeGreaterThan(0)
        expect(dueAt - now).toBeLessThanOrEqual(delay)
        await tab.clock.runFor(dueAt - now - 1)
        // Still waiting for the same try: it did not come early
        expect(await attemptOf()).toBe(triesBefore)
        expect(tries()).toBe(triesBefore)
        await tab.clock.runFor(1)
        await expect.poll(tries).toBe(triesBefore + 1)
      }

      // Out of tries: the red message, with Sync now
      await runClockUntil(tab, api.jobEvents, () => tries() >= RESYNC_MAX_TRIES, 1_000)
      await expect(banner(tab)).toBeVisible()
      // The status region is there, empty and out of sight, before a try is announced in it
      await expect(banner(tab).getByTestId('sync-progress')).toBeAttached()
      await expect(banner(tab).getByTestId('sync-progress')).toHaveCSS('position', 'absolute')
      await expect(banner(tab).getByRole('button', { name: 'Sync now' })).toBeEnabled()
      await tab.clock.runFor(LATEST_CHECK_INTERVAL_MS)
      expect(tries()).toBe(RESYNC_MAX_TRIES)

      // Sync now tries again, and is disabled meanwhile, its progress shown
      await banner(tab).getByRole('button', { name: 'Sync now' }).click()
      await expect(banner(tab).getByTestId('sync-progress')).toContainText('Trying again')
      await expect(banner(tab).getByRole('button', { name: 'Sync now' })).toHaveAttribute(
        'aria-disabled',
        'true',
      )

      // The list answers: the message goes away
      const answered = api.calls('getLibraryImportScanJobs').length
      api.jobEvents.listFailing = false
      // The next try (the page's clock moves it) gets the list
      await runClockUntil(
        tab,
        api.jobEvents,
        () => api.calls('getLibraryImportScanJobs').length > answered,
        1_000,
      )
      await expect(banner(tab)).toHaveCount(0)
      await expect(scanRows(tab)).toHaveCount(0)
    })

    // The resync leaves a gap (its list names an older event than the one the tab holds) and the replay
    // that would fill it is refused: that is a failed try like a failed list, counted and tried again,
    // and the series ends in the red message, not waiting on itself for ever
    test('says so in red when the catch-up after the resync keeps failing, and Sync now recovers', async ({
      page,
      api,
    }) => {
      await stubHeldScan(api, 'before')
      const tab = await openJobsTab(page, api, { clock: true })
      await expect(scanRows(tab)).toHaveCount(1)
      await pauseClock(tab)
      api.jobEvents.freezeListedLatestEventId()
      const missedFrom = api.jobEvents.eventCount

      // The tab misses an event and then hears the next one: a gap, which the server lost and cannot replay
      api.jobEvents.mute(api.hubOf(tab))
      await stubHeldScan(api, 'missed')
      api.jobEvents.loseEvents(missedFrom)
      api.jobEvents.unmute(api.hubOf(tab))
      await stubHeldScan(api, 'last')

      // Each failed try waits its delay, which the test moves once the page says it waits
      for (const [attempt, delay] of [
        [1, RESYNC_FIRST_DELAY_MS],
        [2, RESYNC_SECOND_DELAY_MS],
        [3, RESYNC_THIRD_DELAY_MS],
        [4, RESYNC_FOURTH_DELAY_MS],
      ] as const) {
        await expect
          .poll(async () => {
            const { trying } = await syncStatus(tab)
            return trying?.attempt === attempt && trying.nextTryAt !== null
          })
          .toBe(true)
        await tab.clock.runFor(delay)
      }
      await expect(banner(tab)).toBeVisible()
      expect((await syncStatus(tab)).trying).toBeNull()

      api.jobEvents.unfreezeListedLatestEventId()
      await banner(tab).getByRole('button', { name: 'Sync now' }).click()

      await expect(banner(tab)).toHaveCount(0)
      await expect(scanRows(tab)).toHaveCount(3)
    })

    // The message wraps on a narrow screen: the page below it starts where it ends, not under it
    test('wraps on a phone, and the page starts below it', async ({ page, api }) => {
      const ONE_LINE_HEIGHT = 38
      await stubHeldScan(api, 'before')
      const tab = await openJobsTab(page, api, { clock: true })
      await tab.setViewportSize({ width: 360, height: 700 })
      await expect(scanRows(tab)).toHaveCount(1)
      api.jobEvents.listFailing = true
      const tries = () => api.calls('getLibraryImportScanJobsRefused').length
      await pauseClock(tab)

      await api.jobEvents.restart()
      await runClockUntil(tab, api.jobEvents, () => tries() >= 1)
      await runClockUntil(tab, api.jobEvents, () => tries() >= RESYNC_MAX_TRIES, 1_000)
      await expect(banner(tab)).toBeVisible()

      const message = (await banner(tab).boundingBox())!
      expect(message.height).toBeGreaterThan(ONE_LINE_HEIGHT)
      const nav = (await tab.locator('header.top-nav').boundingBox())!
      expect(Math.round(nav.y)).toBeGreaterThanOrEqual(Math.round(message.y + message.height))
    })
  })
})
