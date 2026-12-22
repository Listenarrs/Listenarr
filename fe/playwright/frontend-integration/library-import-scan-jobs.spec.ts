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
import {
  archive,
  cogButton,
  historyLines,
  incoming,
  incomingBook,
  openHistory,
  openLibraryImport,
  setTabHidden,
  signedIn,
  startScan,
  waitForScanStatus,
  folderSelect,
  expectJobBarStates,
  stubScanFolders,
} from './support/library-import-scan-helpers.js'

// The cog menu and the Jobs page list the scans, mark them stale when the server says so, and clear them.

test.describe('Library Import scans on the cog menu and System > Jobs (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => stubScanFolders(api))

  test('the cog menu and System > Jobs list the scan and lead back to its results', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()

    await cogButton(page).click()
    await expect(page.getByTestId('notification-library-import-scan')).toContainText('Incoming')

    await api.gotoSynced(page, '/jobs')
    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(row).toHaveCount(1)
    const action = row.getByTestId('job-action')
    await expect(action).toHaveAccessibleName('See job results')
    await expect(action).toBeEnabled()

    await action.click()
    await expect(page).toHaveURL(/\/library-import\?rootFolder=1\b/)
    await expect(page.getByTestId('results-header')).toContainText('Results for Incoming')
  })

  test('a scan whose results the server lost (a restart) is stale on the Jobs page', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()

    scan.forget()
    await api.gotoSynced(page, '/jobs')

    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    const action = row.getByTestId('job-action')
    await expect(action).toHaveAccessibleName('See job results')
    await expect(action).toBeDisabled()
    await expect(row.locator('.job-action-wrap')).toHaveAttribute(
      'title',
      /no longer has the results of this scan/,
    )

    // Stale because of the restart: listed under Stale, not counted on the cog
    const cog = page.getByTestId('jobs-menu')
    await expect(cog.locator('.notification-badge')).toHaveCount(0)
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Stale'])
  })

  test('a scan whose results expire while the page is open turns stale when the server says Expired', async ({
    page,
    api,
  }) => {
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await api.jobEvents.idle()
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()

    const cog = page.getByTestId('jobs-menu')
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Finished'])
    scan.expire()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Stale'])

    // Stale from the server's event, and the rows found stay
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
  })

  // Only stale scans can be cleared, all of them whatever the filter shows: a folder's latest scan
  // stays, so the results a folder shows always have their scan in the history
  test('Clear stale erases every stale scan, and keeps the latest scan of each folder', async ({
    page,
    api,
  }) => {
    // The page clock: each scan's end is seen at the next status poll, without waiting for it
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    await openLibraryImport(page, api)
    await openHistory(page)
    // Scans another browser runs, one after the other, each folder shown while its scans end: the tab
    // follows them through the server's events. The first scan of each folder is replaced by the server
    // when the second one starts (stale in the tab's history)
    let seen = 0
    const lastOfFolder = new Map<number, Awaited<ReturnType<typeof api.stubLibraryImportScanJob>>>()
    for (const [folder, name, items] of [
      [incoming, 'scan-a', []],
      [incoming, 'scan-a2', [incomingBook]],
      [archive, 'scan-b', []],
      [archive, 'scan-b2', []],
    ] as const) {
      if (name === 'scan-b') await folderSelect(page).selectOption(String(archive.id))
      // The last scan ends while nobody sees the results area: it counts on the cog
      if (name === 'scan-b2') await setTabHidden(page, true)
      const scan = await api.stubLibraryImportScanJob(folder.id, name, { startedElsewhere: true })
      lastOfFolder.get(folder.id)?.replace(name)
      lastOfFolder.set(folder.id, scan)
      scan.finish([...items])
      // The tab saw this scan end: the history has it, finished, newest first
      await api.jobEvents.idle()
      await expect(historyLines(page)).toHaveCount(++seen)
      await api.jobEvents.idle()
      await expect(historyLines(page).first().getByTestId('job-phase')).toHaveText('Finished')
    }
    // The server's saved results of a folder are those of its last completed scan
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingScanned')
    await expect(cogButton(page).locator('.notification-badge')).toBeVisible()

    await api.gotoSynced(page, '/jobs')
    // Seen here, the cog's jobs are read
    await expect(cogButton(page).locator('.notification-badge')).toHaveCount(0)
    const rows = page.getByTestId('job-row')
    await expect(rows).toHaveCount(4)
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (2)', 'Stale (2)'])
    await expect(rows.getByTestId('job-dismiss')).toHaveCount(2)
    // The filter shows Incoming's scans only: Archive's stale scan is cleared too
    await page.getByLabel('Filter jobs').fill('Incoming')
    await page.getByTestId('jobs-clear-stale').click()
    await page.getByLabel('Filter jobs').fill('')
    await expect(rows).toHaveCount(2)
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (2)'])
    await expect(rows.getByTestId('job-dismiss')).toHaveCount(0)
    await expect(page.getByTestId('jobs-clear-stale')).toBeDisabled()

    await api.gotoSynced(page, `/library-import?rootFolder=${incoming.id}`)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await openHistory(page)
    await expect(historyLines(page)).toHaveCount(2)
    await expect(historyLines(page).getByTestId('job-phase')).toHaveText(['Finished', 'Finished'])
  })

  // The server says it: a newer scan of the folder started, so it no longer holds the older one
  test('a newer scan of the same folder makes the older one stale on the Jobs page', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    first.finish([])
    await api.jobEvents.idle()
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    // The latest stub answers first: the second click starts the second job
    const second = await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await startScan(page, api, 'scan-a2')
    second.finish([incomingBook])
    await api.jobEvents.idle()
    await waitForScanStatus(page, 'done')

    // Asked about when the Jobs page opens
    await api.gotoSynced(page, '/jobs')
    const cog = page.getByTestId('jobs-menu')
    // Seen on the Jobs page: read
    await expect(cog.locator('.notification-badge')).toHaveCount(0)
    const rows = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(rows).toHaveCount(2)
    await expectJobBarStates(rows, ['done', 'stale'])
    const seeResults = rows.getByRole('button', { name: 'See job results' })
    await expect(seeResults.first()).toBeEnabled()
    const stale = seeResults.last()
    await expect(stale).toBeDisabled()
    // The tooltip is on the button's wrapper: a disabled button shows none in every browser
    await expect(rows.locator('.job-action-wrap').last()).toHaveAttribute(
      'title',
      /replaced by a more recent scan of the same folder/,
    )

    // The page separates the phases
    await expect(page.getByTestId('jobs-section')).toHaveText(['Finished (1)', 'Stale (1)'])

    // The cog lists the stale scan under its own header
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Finished', 'Stale'])
  })

  // One new scan is one notification: the older scan of the folder turning stale is not news again
  test('a newer scan of the folder counts once on the cog, though it makes the older one stale', async ({
    page,
    api,
  }) => {
    await page.clock.install()
    await api.stubAccount(signedIn)
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    first.finish([])
    await api.jobEvents.idle()
    await expect(page.getByRole('heading', { name: 'All files are in your library' })).toBeVisible()
    // The user reads the cog: the first scan is read
    await cogButton(page).click()
    await expect(cogButton(page)).toHaveAccessibleName('Jobs')
    await cogButton(page).click()

    const second = await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    // The new scan runs while nobody sees the results area, else it is read as it changes
    await setTabHidden(page, true)
    await startScan(page, api, 'scan-a2')
    second.finish([incomingBook])
    await api.jobEvents.idle()
    await waitForScanStatus(page, 'done')

    // The older scan is stale (asked about at the start), and only the new scan is unread
    await api.jobEvents.idle()
    await expect(cogButton(page)).toHaveAccessibleName('Jobs, 1 unread')
  })

  test('the Jobs and notification menus stay on screen on a narrow phone', async ({
    page,
    api,
  }) => {
    await api.stubAccount(signedIn)
    await page.setViewportSize({ width: 360, height: 740 })
    await openLibraryImport(page, api)

    for (const [testId, name] of [
      ['jobs-menu', 'Jobs'],
      ['notifications-menu', 'Notifications'],
    ]) {
      const menu = page.getByTestId(testId)
      const button = menu.getByRole('button', { name, exact: true })
      await button.click()
      const box = await menu.locator('.notification-dropdown').boundingBox()
      expect(box, `${name} menu`).not.toBeNull()
      expect(box!.x, `${name} menu's left edge`).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width, `${name} menu's right edge`).toBeLessThanOrEqual(360)
      await button.click()
    }
  })
})
