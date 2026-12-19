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
import type { Locator, Page } from '@playwright/test'
import {
  expect,
  libraryImportUnmatchedFixture,
  rootFolderFixture,
  type ApiStubs,
} from '../../support/test.js'

// What the Library Import scan specs share: the folders, the page's locators, and the steps they
// repeat. The stubbed server's own states are in support/library-import-scan-job-stub.
export const incoming = { id: 1, name: 'Incoming', path: '/incoming' }
export const archive = { id: 2, name: 'Archive', path: '/archive' }
// The page follows a job by polling it every 5 s (SignalR only speeds it up)
export const jobEnd = { timeout: 10_000 }
export const rootFolders = [
  rootFolderFixture({
    ...incoming,
    isDefault: true,
    canScanFilesystem: true,
    canMutateFilesystem: true,
  }),
  rootFolderFixture({ ...archive, canScanFilesystem: true, canMutateFilesystem: true }),
]
// The folder list's answer held back until the test releases it: what the page shows meanwhile
export function heldFolderList() {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  return { held, release }
}
export const signedIn = { authenticated: true, name: 'admin' }
// The modal footer's side padding (2rem)
export const PHONE_FOOTER_PADDING = 32

export const incomingBook = libraryImportUnmatchedFixture({
  fullPath: '/incoming/Author/Found Book/Found Book.m4b',
  relativePath: 'Author/Found Book',
  bookFolder: '/incoming/Author/Found Book',
  title: 'Found Book',
  author: 'Author',
})

export const waitingModal = (page: Page) => page.getByTestId('waiting-modal')
export const toast = (page: Page) => page.locator('.toast-item')
export const folderSelect = (page: Page) => page.locator('select.folder-select')
export const cancelScanButton = (page: Page) => page.getByTestId('cancel-scan-button')
// The wheel over the results area, with its line, while a scan runs
export const scanningWheel = (page: Page) => page.getByTestId('results-reveal-pending')
export const scanRunningModal = (page: Page) => page.getByTestId('scan-running-modal')
export const scanError = (page: Page) => page.getByTestId('scan-error')
export const historyLines = (page: Page) => page.getByTestId('scan-history-item')
// The cog's button, its name carrying the unread count ('Jobs, 2 unread')
export const cogButton = (page: Page) =>
  page.getByTestId('jobs-menu').getByRole('button', { name: /^Jobs(, \d+ unread)?$/ })

// The tab is hidden (or shown again), as the browser tells the page: nobody sees the results area
export async function setTabHidden(page: Page, hidden: boolean) {
  await page.evaluate((hiddenNow) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenNow })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
}

// The states the state bars of the Jobs page's rows show (running, done, failed, stale...), in order
export async function expectJobBarStates(rows: Locator, states: string[]) {
  await expect
    .poll(() =>
      rows
        .getByTestId('job-bar')
        .evaluateAll((bars) => bars.map((bar) => bar.getAttribute('data-state'))),
    )
    .toEqual(states)
}

export async function openHistory(page: Page) {
  const toggle = page.getByTestId('scan-history-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveText('Hide scan history (last 10)')
}

/**
 * Freezes the page clock: until `runFor`, no page timer fires. `clock.install()` alone leaves the
 * clock ticking in real time, so on a slow machine a 300 ms fade can end between two assertions of
 * the state it is in.
 */
export async function pauseClock(page: Page) {
  const now = await page.evaluate(() => Date.now())
  // Room for a slow machine: the clock keeps running between the read and the pause
  await page.clock.pauseAt(new Date(now + 1_000))
}

export async function openLibraryImport(page: Page, api: ApiStubs, folderId = incoming.id) {
  await api.gotoSynced(page, `/library-import?rootFolder=${folderId}`)
  await api.wait('getRootFolders')
  await expect(folderSelect(page)).toHaveValue(String(folderId))
}

// The current scan's status, as the page shows it on the scan section
export async function waitForScanStatus(page: Page, status: string, timeout?: { timeout: number }) {
  await expect(page.locator(`[data-scan-status="${status}"]`).first()).toBeAttached(timeout)
}

export async function startScan(page: Page, api: ApiStubs, name: string) {
  await page.getByTestId('scan-button').click()
  await api.wait(`startLibraryImportScan-${name}`)
  // The start answered: the scan runs
  await waitForScanStatus(page, 'running')
}

/** The stubs every scan spec starts from: two folders, an empty library, no saved results. */
export async function stubScanFolders(api: ApiStubs) {
  await api.stubRootFolders(rootFolders)
  await api.stubLibrary([])
  await api.stubLibraryImportSavedResults(incoming.id, [], 'savedIncoming')
  await api.stubLibraryImportSavedResults(archive.id, [], 'savedArchive')
}

/**
 * Another browser is scanning Incoming: this page's Scan joins that scan, which is followed at once
 * (nothing to decide).
 */
export async function joinScanElsewhere(page: Page, api: ApiStubs) {
  const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
    startedElsewhere: true,
  })
  await openLibraryImport(page, api)
  await page.getByTestId('scan-button').click()
  await api.wait('startLibraryImportScan-elsewhere')
  await expect(scanningWheel(page)).toBeVisible()
  return scan
}

/** Another browser's scan of Archive is running: this page's Scan of Incoming is queued behind it and the modal asks. */
export async function queueScanBehindArchive(page: Page, api: ApiStubs) {
  const scan = await api.stubLibraryImportScanJob(incoming.id, 'queued', {
    queuedBehind: { rootFolderPath: '/archive', startedAt: '2026-01-01T00:00:00Z' },
  })
  await openLibraryImport(page, api)
  await page.getByTestId('scan-button').click()
  await api.wait('startLibraryImportScan-queued')
  await expect(waitingModal(page)).toBeVisible()
  return scan
}

// Runs the paused page clock in small steps until the locator shows, then stops: a step (100 ms) is
// shorter than a room (200 ms) and than the reveal's hold (500 ms), so what shows is asserted within
// one step of showing, whatever the speed of the machine. The server's answers arrive in real time
// between steps; the page's timers move only here. It gives up after 30 s of real time, however
// slow the server: the wait is for the element, not for a number of steps.
export async function runUntil(page: Page, locator: Locator) {
  const STEP_MS = 100
  const REAL_TIME_LIMIT_MS = 30_000
  const giveUpAt = Date.now() + REAL_TIME_LIMIT_MS
  while ((await locator.count()) === 0 && Date.now() < giveUpAt) await page.clock.runFor(STEP_MS)
  await expect(locator.first(), 'nothing showed while the page clock ran').toBeAttached({
    timeout: 1_000,
  })
}

// Runs the paused page clock in small steps until the condition holds, as `runUntil` does for an element:
// what the page waits for (a request sent again after its delay) comes once its timer exists, which the
// page sets when the server's answer reaches it, in real time. Gives up after 30 s of real time.
export async function runClockUntil(page: Page, condition: () => boolean, stepMs = 250) {
  const giveUpAt = Date.now() + 30_000
  while (!condition() && Date.now() < giveUpAt) {
    await page.clock.runFor(stepMs)
    await page.waitForTimeout(20)
  }
  expect(condition(), 'the condition never held while the page clock ran').toBe(true)
}
