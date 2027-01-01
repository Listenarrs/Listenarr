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
// The reveal of the results area: its line stays readable for 300 ms, then fades over 200 ms
export const REVEAL_MS = 500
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

// The paused clock is set a little ahead of the page's own: the page's time moves on in real time between
// being read and the pause, so a pause set too near is in the past and is tried again, at the same margin,
// re-reading the page's time (a bigger margin would let timers fire on the way)
const PAUSE_MARGIN_MS = 50
const PAUSE_TRIES = 20

/**
 * Freezes the page clock: until `runFor`, no page timer fires. `clock.install()` alone leaves the
 * clock ticking in real time, so on a slow machine a 300 ms fade can end between two assertions of
 * the state it is in. The page's time moves on at most the margin (50 ms) per try before the pause
 * is set, so a page timer due within that time may fire first.
 */
export async function pauseClock(page: Page) {
  for (let tries = 1; ; tries++) {
    const now = await page.evaluate(() => Date.now())
    try {
      await page.clock.pauseAt(new Date(now + PAUSE_MARGIN_MS))
      return
    } catch (refused) {
      // Only a pause in the past is tried again, later
      if (tries >= PAUSE_TRIES || !/past|before|already/i.test(String(refused))) throw refused
    }
  }
}

// A move to another page of the app, with no page load
export async function goInApp(page: Page, url: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, url)
}

export async function openLibraryImport(page: Page, api: ApiStubs, folderId = incoming.id) {
  await api.gotoSynced(page, `/library-import?rootFolder=${folderId}`)
  await api.wait('getRootFolders')
  await expect(folderSelect(page)).toHaveValue(String(folderId))
}

// The current scan's status, as the page shows it on the scan section
export async function waitForScanStatus(page: Page, status: string) {
  await expect(page.locator(`[data-scan-status="${status}"]`).first()).toBeAttached()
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

// For a clock that waits for no server: what the page waits for is not armed by one
export const NO_SERVER = { idle: async () => undefined }

// The test's server, for what moves the page clock: it answers before the clock moves on
type ServerSignal = { idle: () => Promise<void> }

// How much page time the clock may be run for while a test waits for something: past it the wait is a
// failure naming what it waited for, not a hang until the test's own timeout
const RUN_CAP_MS = 120_000

// Runs the paused page clock in small steps until the condition holds, then stops. Each step waits for
// the server to be idle: what the page waits for (a request sent again after its delay, a reveal) is
// armed by the server's answer, so the clock does not move before it. A step is shorter than a room
// (200 ms) and than the reveal's hold (500 ms), so what shows is asserted within one step of showing,
// whatever the speed of the machine.
export async function runClockUntil(
  page: Page,
  server: ServerSignal,
  condition: () => boolean | Promise<boolean>,
  stepMs = 250,
  waitedFor = 'the condition',
) {
  let ran = 0
  let steps = 0
  while (!(await condition())) {
    if (ran >= RUN_CAP_MS)
      throw new Error(
        `Still waiting for ${waitedFor} after ${steps} steps of ${stepMs} ms (${ran} ms of page time)`,
      )
    await server.idle()
    await page.clock.runFor(stepMs)
    ran += stepMs
    steps++
  }
}

// Runs the paused page clock until the locator shows
export async function runUntil(page: Page, server: ServerSignal, locator: Locator) {
  const STEP_MS = 100
  await runClockUntil(
    page,
    server,
    async () => (await locator.count()) > 0,
    STEP_MS,
    `${locator} to show`,
  )
  await expect(locator.first(), 'nothing showed while the page clock ran').toBeAttached()
}

/**
 * Where the tab's job event service is in its tries to sync, read in the page: `trying.nextTryAt` is set
 * once the wait before a try began (its timer armed on the page's clock), so a test moves the clock
 * only then. The module is the one the app runs (the dev server serves it once).
 */
export async function syncStatus(page: Page) {
  return page.evaluate(async () => {
    const servicePath = '/src/services/jobEvents/index.ts'
    const { getJobEventService } = (await import(/* @vite-ignore */ servicePath)) as {
      getJobEventService: () => {
        status: {
          outOfSync: boolean
          trying: { attempt: number; of: number; nextTryAt: number | null } | null
        }
      }
    }
    const { outOfSync, trying } = getJobEventService().status
    return { outOfSync, trying: trying ? { ...trying } : null }
  })
}

// The tooltip of a DisabledReason wrapper: drawn at the page's level, the wrapper names it
export async function tipOf(wrapper: Locator): Promise<Locator> {
  const id = await wrapper.getAttribute('data-tip-id')
  return wrapper.page().locator(`[id="${id}"]`)
}

// The reason a wrapper says (waited for: the wrapper may get it a moment after the test looks)
export async function expectReason(wrapper: Locator, reason: string | RegExp) {
  await expect(wrapper).toHaveAttribute('data-tip-id', /.+/)
  await expect(await tipOf(wrapper)).toHaveText(reason)
}

/**
 * Hovers the wrapper of a button that waits: its tooltip is shown whole, inside the viewport, and on top
 * of what is under it (nothing cuts it, whatever grid or modal holds the wrapper).
 */
export async function expectTipWhole(page: Page, wrapper: Locator) {
  // A disabled button gets no mouse events in every browser: under the pointer is the wrapper, not it
  // and the cursor there still says the button can't be pressed. Asked once the hover is done: it waits
  // for the wrapper to take the pointer (a Jobs row being revealed takes none yet)
  await wrapper.hover()
  const underPointer = await wrapper.evaluate((element) => {
    const button = element.querySelector(':disabled')
    if (!button) return { hit: 'no disabled control', cursor: null }
    const box = button.getBoundingClientRect()
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    const where = !hit
      ? 'nothing'
      : button.contains(hit)
        ? 'the disabled control'
        : element.contains(hit)
          ? 'wrapper'
          : 'outside the wrapper'
    return { hit: where, cursor: hit ? getComputedStyle(hit).cursor : null }
  })
  if (underPointer.hit !== 'no disabled control') {
    expect(underPointer.hit).toBe('wrapper')
    expect(underPointer.cursor).toBe('not-allowed')
  }
  const tip = await tipOf(wrapper)
  await expect(tip).toBeVisible()
  const viewport = page.viewportSize()!
  const box = (await tip.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height)
  // Above the overlay of a modal that holds the wrapper, whichever of the two the page drew last
  const layers = await page.evaluate(
    (id) => {
      const overlay = document.querySelector('.modal-overlay')
      const layerOf = (element: Element | null) =>
        element ? Number(getComputedStyle(element).zIndex) : null
      return { tip: layerOf(document.getElementById(id)), overlay: layerOf(overlay) }
    },
    (await wrapper.getAttribute('data-tip-id')) ?? '',
  )
  if (layers.overlay !== null) expect(layers.tip).toBeGreaterThan(layers.overlay)
  // What is at each corner of the tooltip (it takes no pointer for itself, so the test lets it)
  const corners = await tip.evaluate((element) => {
    element.style.pointerEvents = 'auto'
    const rect = element.getBoundingClientRect()
    // Inside the rounded corners (4 px radius)
    const inset = 6
    return [
      [rect.left + inset, rect.top + inset],
      [rect.right - inset, rect.top + inset],
      [rect.left + inset, rect.bottom - inset],
      [rect.right - inset, rect.bottom - inset],
    ].map(([x, y]) => {
      const hit = document.elementFromPoint(x!, y!)
      return hit === element || element.contains(hit)
    })
  })
  expect(corners).toEqual([true, true, true, true])
}
