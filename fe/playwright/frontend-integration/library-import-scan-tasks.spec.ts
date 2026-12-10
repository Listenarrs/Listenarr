import type { Page } from '@playwright/test'
import {
  expect,
  libraryImportUnmatchedFixture,
  rootFolderFixture,
  test,
  type ApiStubs,
} from '../support/test.js'

// Library Import scans as tasks of the folder that started them (#1078, PR 1): Cancel Scan, replacing a
// running scan, a failed scan's reason, the scan history, results kept to their folder, reload, the cog
// menu and System > Jobs.
const incoming = { id: 1, name: 'Incoming', path: '/incoming' }
const archive = { id: 2, name: 'Archive', path: '/archive' }
// The page follows a job by polling it every 2.5 s (SignalR only speeds it up)
const jobEnd = { timeout: 10_000 }
const rootFolders = [
  rootFolderFixture({
    ...incoming,
    isDefault: true,
    canScanFilesystem: true,
    canMutateFilesystem: true,
  }),
  rootFolderFixture({ ...archive, canScanFilesystem: true, canMutateFilesystem: true }),
]
// Long enough to act while the page waits for its folder list
const slowFolders = 3_000
const signedIn = { authenticated: true, name: 'admin' }
// The modal footer's side padding (2rem)
const PHONE_FOOTER_PADDING = 32

const incomingBook = libraryImportUnmatchedFixture({
  fullPath: '/incoming/Author/Found Book/Found Book.m4b',
  relativePath: 'Author/Found Book',
  bookFolder: '/incoming/Author/Found Book',
  title: 'Found Book',
  author: 'Author',
})

const folderSelect = (page: Page) => page.locator('select.folder-select')
const cancelScanButton = (page: Page) => page.getByTestId('cancel-scan-button')
const scanningPanel = (page: Page) => page.getByText('Scanning for unmatched audio files...')
const replaceScanModal = (page: Page) => page.getByTestId('replace-scan-modal')
const historyLines = (page: Page) => page.getByTestId('scan-history-item')
// The cog's button, its name carrying the unread count ('Jobs, 2 unread')
const cogButton = (page: Page) =>
  page.getByTestId('jobs-menu').getByRole('button', { name: /^Jobs(, \d+ unread)?$/ })

async function openHistory(page: Page) {
  const toggle = page.getByTestId('scan-history-toggle')
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveText('Hide scan history (10 last)')
}

async function openLibraryImport(page: Page, api: ApiStubs, folderId = incoming.id) {
  await page.goto(`/library-import?rootFolder=${folderId}`)
  await api.wait('getRootFolders')
  await expect(folderSelect(page)).toHaveValue(String(folderId))
}

async function startScan(page: Page, api: ApiStubs, name: string) {
  await page.getByTestId('scan-button').click()
  await api.wait(`startLibraryImportScan-${name}`)
  // The start answered: the scan runs
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? 'null')?.status,
      ),
    )
    .toBe('running')
}

test.describe('Library Import scan tasks (API-stubbed)', () => {
  test.beforeEach(async ({ api }) => {
    await api.stubRootFolders(rootFolders)
    await api.stubLibrary([])
    await api.stubLibraryImportSavedResults(incoming.id, [], 'savedIncoming')
    await api.stubLibraryImportSavedResults(archive.id, [], 'savedArchive')
  })

  test('Cancel Scan is enabled while the folder shown is scanned, and cancels the job', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await expect(cancelScanButton(page)).toBeDisabled()

    await startScan(page, api, 'scan-a')
    await expect(scanningPanel(page)).toBeVisible()
    await expect(cancelScanButton(page)).toBeEnabled()

    // Another folder shown: nothing of its own to cancel
    await folderSelect(page).selectOption(String(archive.id))
    await expect(cancelScanButton(page)).toBeDisabled()
    await folderSelect(page).selectOption(String(incoming.id))
    await expect(cancelScanButton(page)).toBeEnabled()

    await cancelScanButton(page).click()
    await api.wait('cancelLibraryImportScan-scan-a')
    await expect(cancelScanButton(page)).toBeDisabled()
    await openHistory(page)
    await expect(historyLines(page).first()).toContainText('Incoming')
    await expect(historyLines(page).first()).toContainText('Canceled')
  })

  test("a failed scan shows its reason in place of the folder's results", async ({ page, api }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    scan.fail(
      'The unmatched scan failed. Review the server logs for details.',
      'folder-unavailable',
    )
    const error = page.getByTestId('scan-error')
    await expect(error).toContainText('Folder became unavailable', jobEnd)
    await expect(error).toContainText('Check the disk or network mount')
    await expect(page.getByText('No scan results yet')).toHaveCount(0)
    await expect(cancelScanButton(page)).toBeDisabled()

    // Another folder shows its own results, and the failure comes back with its folder
    await folderSelect(page).selectOption(String(archive.id))
    await expect(error).toHaveCount(0)
    await folderSelect(page).selectOption(String(incoming.id))
    await expect(error).toContainText('Folder became unavailable')
  })

  test.describe('a Scan refused: the folder is already scanned (another tab or browser)', () => {
    const runningScanModal = (page: Page) => page.getByTestId('running-scan-modal')
    const startedElsewhere = { enqueuedAt: '2026-10-21T10:30:00Z' }

    async function refusedScan(page: Page, api: ApiStubs) {
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'elsewhere', {
        startedElsewhere,
      })
      await openLibraryImport(page, api)
      await page.getByTestId('scan-button').click()
      await api.wait('startLibraryImportScan-elsewhere')
      await expect(runningScanModal(page)).toContainText('A scan of this folder is already running')
      return scan
    }

    test('is followed: the page shows that scan running, then its results', async ({
      page,
      api,
    }) => {
      const scan = await refusedScan(page, api)
      await expect(runningScanModal(page)).toContainText('Incoming')
      await expect(runningScanModal(page)).toContainText('Running')

      await runningScanModal(page).getByRole('button', { name: 'Follow this scan' }).click()

      await expect(runningScanModal(page)).toHaveCount(0)
      await expect(scanningPanel(page)).toBeVisible()
      await expect(cancelScanButton(page)).toBeEnabled()
      expect(api.calls('cancelLibraryImportScan-elsewhere')).toHaveLength(0)
      scan.finish([incomingBook])
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
    })

    // The tabs share the scan: canceled in one, it ends canceled in the other
    test('followed, ends canceled here when the other tab cancels it', async ({ page, api }) => {
      const scan = await refusedScan(page, api)
      await runningScanModal(page).getByRole('button', { name: 'Follow this scan' }).click()
      await expect(scanningPanel(page)).toBeVisible()

      scan.cancel()

      await expect(scanningPanel(page)).toHaveCount(0, jobEnd)
      await openHistory(page)
      await expect(historyLines(page).first()).toContainText('Canceled')
    })

    test('is replaced: canceled, then a new scan of the folder starts', async ({ page, api }) => {
      await refusedScan(page, api)
      await api.stubLibraryImportScanJob(incoming.id, 'scan-new')

      await runningScanModal(page)
        .getByRole('button', { name: 'Cancel it and start a new scan' })
        .click()

      const canceled = await api.wait('cancelLibraryImportScan-elsewhere')
      expect(canceled.request.url).toContain('/started-elsewhere-elsewhere/cancel')
      await api.wait('startLibraryImportScan-scan-new')
      await expect(runningScanModal(page)).toHaveCount(0)
      await expect(scanningPanel(page)).toBeVisible()
    })

    test('says it is done when it ends while open, and Use its results shows them', async ({
      page,
      api,
    }) => {
      const scan = await refusedScan(page, api)

      scan.finish([incomingBook])

      await expect(runningScanModal(page)).toContainText('This scan is done', jobEnd)
      await expect(runningScanModal(page)).toContainText('its results will then be stale')
      await runningScanModal(page).getByRole('button', { name: 'Use its results' }).click()
      await expect(runningScanModal(page)).toHaveCount(0)
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    })

    // The user has to choose: the offer stays on Library Import only, until answered
    test('is offered again back on the page and after a reload, never elsewhere', async ({
      page,
      api,
    }) => {
      await refusedScan(page, api)

      await page.goto('/jobs')
      await expect(page.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible()
      await expect(runningScanModal(page)).toHaveCount(0)
      await page.goBack()
      await expect(runningScanModal(page)).toContainText('A scan of this folder is already running')
      await page.reload()
      await expect(runningScanModal(page)).toContainText('A scan of this folder is already running')

      // Closed while it runs: the page follows it
      await runningScanModal(page).getByRole('button', { name: 'Close dialog' }).click()
      await expect(runningScanModal(page)).toHaveCount(0)
      await expect(scanningPanel(page)).toBeVisible()
    })

    // On a phone each answer takes the modal's full width (the footer stacks them)
    test('shows its answers full width on a phone', async ({ page, api }) => {
      await page.setViewportSize({ width: 375, height: 740 })
      await refusedScan(page, api)

      const footer = await runningScanModal(page).locator('.modal-footer').boundingBox()
      for (const name of ['Follow this scan', 'Cancel it and start a new scan']) {
        const answer = await runningScanModal(page).getByRole('button', { name }).boundingBox()
        // The footer's padding on each side, nothing more
        expect(footer!.width - answer!.width).toBeLessThanOrEqual(PHONE_FOOTER_PADDING * 2)
      }
    })

    test('says it is gone once the server no longer knows it, and Cancel closes', async ({
      page,
      api,
    }) => {
      const scan = await refusedScan(page, api)

      scan.forget()

      await expect(runningScanModal(page)).toContainText('This scan is no longer available', jobEnd)
      await runningScanModal(page).getByRole('button', { name: 'Cancel', exact: true }).click()
      await expect(runningScanModal(page)).toHaveCount(0)
      await expect(scanningPanel(page)).toHaveCount(0)
    })
  })

  // Every tab of the browser shares the scans: a scan started in one tab is followed in the others,
  // which never start a second scan of its folder
  test.describe('shared by every tab of the browser', () => {
    test('a tab follows the scan another tab started, and sends no start of its own', async ({
      page,
      api,
    }) => {
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
      await openLibraryImport(page, api)
      await startScan(page, api, 'scan-a')

      const secondTab = await page.context().newPage()
      await secondTab.goto(`/library-import?rootFolder=${incoming.id}`)
      await expect(folderSelect(secondTab)).toHaveValue(String(incoming.id))
      await expect(scanningPanel(secondTab)).toBeVisible()
      await expect(cancelScanButton(secondTab)).toBeEnabled()

      // Scan there asks first, as for a scan of this tab; Cancel leaves the scan running
      await secondTab.getByTestId('scan-button').click()
      await replaceScanModal(secondTab).getByRole('button', { name: 'Cancel', exact: true }).click()
      expect(api.calls('startLibraryImportScan-scan-a')).toHaveLength(1)

      // The server's saved results of a folder are those of its last completed scan
      await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingScanned')
      scan.finish([incomingBook])
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
      await expect(secondTab.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
      await openHistory(secondTab)
      await expect(historyLines(secondTab)).toHaveCount(1)
      await expect(historyLines(secondTab).first()).toContainText('Finished')
    })

    test('Clear stale in one tab clears the history of the others', async ({ page, api }) => {
      for (const [name, items] of [
        ['scan-a', []],
        ['scan-a2', [incomingBook]],
      ] as const) {
        const scan = await api.stubLibraryImportScanJob(incoming.id, name)
        if (name === 'scan-a') await openLibraryImport(page, api)
        await startScan(page, api, name)
        scan.finish([...items])
        await expect
          .poll(
            () =>
              page.evaluate(
                () =>
                  JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? 'null')
                    ?.status,
              ),
            jobEnd,
          )
          .toBe('done')
      }
      await openHistory(page)
      await expect(historyLines(page)).toHaveCount(2)

      const jobsTab = await page.context().newPage()
      await jobsTab.goto('/jobs')
      await jobsTab.getByTestId('jobs-clear-stale').click()
      await expect(jobsTab.getByTestId('job-row')).toHaveCount(1)

      await expect(historyLines(page)).toHaveCount(1)
    })

    // The browser restarted: no page left open, the scans come back with the next one
    test('keeps the scans across a browser restart', async ({ page, api }) => {
      const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
      await openLibraryImport(page, api)
      await startScan(page, api, 'scan-a')
      scan.finish([incomingBook])
      await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
      const context = page.context()
      await page.close()

      const reopened = await context.newPage()
      await reopened.goto(`/library-import?rootFolder=${incoming.id}`)
      await openHistory(reopened)
      await expect(historyLines(reopened)).toHaveCount(1)
      await expect(historyLines(reopened).first()).toContainText('Incoming')
    })
  })

  test('Scan while a scan runs shows the pending scan, then keeps or replaces it', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    // The folder list is not locked while a scan runs, nor is Scan
    await expect(folderSelect(page)).toBeEnabled()
    await folderSelect(page).selectOption(String(archive.id))
    await expect(page.getByTestId('scan-button')).toBeEnabled()
    await page.getByTestId('scan-button').click()
    await expect(replaceScanModal(page)).toContainText(
      'cancel the pending scan and start a new one',
    )
    await expect(replaceScanModal(page)).toContainText('Incoming')
    await expect(replaceScanModal(page)).toContainText('/incoming')

    await replaceScanModal(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(replaceScanModal(page)).toHaveCount(0)
    await expect(folderSelect(page)).toHaveValue(String(archive.id))
    expect(api.calls('cancelLibraryImportScan-scan-a')).toHaveLength(0)
    expect(api.calls('startLibraryImportScan-scan-b')).toHaveLength(0)

    await page.getByTestId('scan-button').click()
    await replaceScanModal(page).getByRole('button', { name: 'Continue' }).click()
    await api.wait('cancelLibraryImportScan-scan-a')
    await api.wait('startLibraryImportScan-scan-b')
    await expect(scanningPanel(page)).toBeVisible()
    await openHistory(page)
    await expect(historyLines(page).nth(0)).toContainText('Archive')
    await expect(historyLines(page).nth(0)).toContainText('Scanning')
    await expect(historyLines(page).nth(1)).toContainText('Incoming')
    await expect(historyLines(page).nth(1)).toContainText('Canceled')
  })

  test('Continue starts the new scan even when the pending one ended meanwhile', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await page.getByTestId('scan-button').click()
    await expect(replaceScanModal(page)).toBeVisible()

    scan.finish([])
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? 'null')
                ?.status,
          ),
        jobEnd,
      )
      .toBe('done')
    // The latest stub answers first: Continue starts the second job
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await replaceScanModal(page).getByRole('button', { name: 'Continue' }).click()

    await api.wait('startLibraryImportScan-scan-a2')
    expect(api.calls('cancelLibraryImportScan-scan-a')).toHaveLength(0)
  })

  test("a scan's results go to its folder while another folder is shown", async ({ page, api }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    await folderSelect(page).selectOption(String(archive.id))
    await expect(page.getByTestId('results-header')).toContainText('Results for Archive')

    // The server keeps the results of the folder it scanned
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingAfterScan')
    scan.finish([incomingBook])
    await openHistory(page)
    await expect(historyLines(page).first()).toContainText('1 unmatched book', jobEnd)
    await expect(page.getByTestId('results-header')).toContainText('Results for Archive')
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toHaveCount(0)

    // The history line leads to the folder of its results
    await expect(historyLines(page).first().getByTestId('job-phase')).toHaveText('Finished')
    await historyLines(page).first().getByTestId('scan-history-link').click()
    await expect(page.getByTestId('results-header')).toContainText('Results for Incoming')
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await expect(page).toHaveURL(/[?&]rootFolder=1\b/)
    await expect(folderSelect(page)).toHaveValue(String(incoming.id))

    // A newer scan of the folder: the older line goes stale, and no longer leads anywhere
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await startScan(page, api, 'scan-a2')
    await expect(historyLines(page).nth(0).getByTestId('job-phase')).toHaveText('In progress')
    await expect(historyLines(page).nth(1).getByTestId('job-phase')).toHaveText('Stale')
    await expect(historyLines(page).nth(1).getByTestId('scan-history-link')).toHaveCount(0)
  })

  test('a running scan comes back after a reload and is followed to its end', async ({
    page,
    api,
  }) => {
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await expect(scanningPanel(page)).toBeVisible()

    await page.reload()
    await expect(scanningPanel(page)).toBeVisible()
    await expect(cancelScanButton(page)).toBeEnabled()
    expect(api.calls('startLibraryImportScan-scan-a')).toHaveLength(1)

    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingAfterScan')
    scan.finish([incomingBook])
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)
    await expect(cancelScanButton(page)).toBeDisabled()
  })

  test("the history names the scan's folder while the folder list loads", async ({ page, api }) => {
    // Signed in: the app restores the scan before the page has its folder list
    await api.stubAccount(signedIn)
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')

    await api.stubRootFolders(rootFolders, slowFolders)
    await page.reload()
    await page.getByTestId('scan-history-toggle').click({ timeout: slowFolders / 2 })
    await expect(historyLines(page).first()).toContainText('Incoming', { timeout: slowFolders / 2 })
    await expect(historyLines(page).first()).not.toContainText('a removed folder')
  })

  test("a job's link followed while the page loads shows that folder", async ({ page, api }) => {
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(archive.id, 'scan-b')
    await openLibraryImport(page, api, archive.id)
    await startScan(page, api, 'scan-b')
    scan.finish([])
    await expect(page.getByText('All files are in your library')).toBeVisible(jobEnd)

    // Back on another folder, and the scan's link followed before the folder list has arrived
    await api.stubRootFolders(rootFolders, slowFolders)
    await page.goto(`/library-import?rootFolder=${incoming.id}`)
    await cogButton(page).click()
    await page.getByTestId('notification-library-import-scan').getByRole('link').click()

    await expect(folderSelect(page)).toHaveValue(String(archive.id), jobEnd)
    await expect(page).toHaveURL(/[?&]rootFolder=2\b/)
    await expect(page.getByTestId('requested-folder-missing')).toHaveCount(0)
    await expect(page.getByTestId('results-header')).toContainText('Results for Archive')
  })

  test('the cog menu and System > Jobs list the scan and lead back to its results', async ({
    page,
    api,
  }) => {
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    await cogButton(page).click()
    await expect(page.getByTestId('notification-library-import-scan')).toContainText('Incoming')

    await page.goto('/jobs')
    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(row).toHaveCount(1)
    const action = row.getByTestId('job-action')
    await expect(action).toHaveText('See job results')
    await expect(action).toBeEnabled()

    await action.click()
    await expect(page).toHaveURL(/\/library-import\?rootFolder=1\b/)
    await expect(page.getByTestId('results-header')).toContainText('Results for Incoming')
  })

  test('a scan whose results the server lost (a restart) is stale on the Jobs page', async ({
    page,
    api,
  }) => {
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    scan.finish([incomingBook])
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    scan.forget()
    await page.goto('/jobs')

    const row = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    const action = row.getByTestId('job-action')
    await expect(action).toHaveText('See job results')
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

  test('a scan whose results expire while the page is open turns stale, without asking the server', async ({
    page,
    api,
  }) => {
    await api.stubAccount(signedIn)
    const scan = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    // The server keeps the job two more seconds
    scan.finish([incomingBook], { expiresAt: new Date(Date.now() + 2_000).toISOString() })
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible(jobEnd)

    const cog = page.getByTestId('jobs-menu')
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['Stale'], {
      timeout: 10_000,
    })

    // Known from the server's answer: nothing was asked, and the rows found stay
    expect(api.calls('getLibraryImportScanStatus-scan-a')).toHaveLength(0)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
  })

  // Only stale scans can be cleared, all of them whatever the filter shows: a folder's latest scan
  // stays, so the results a folder shows always have their scan in the history
  test('Clear stale erases every stale scan, and keeps the latest scan of each folder', async ({
    page,
    api,
  }) => {
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    for (const [folder, name, items] of [
      [incoming, 'scan-a', []],
      [incoming, 'scan-a2', [incomingBook]],
      [archive, 'scan-b', []],
      [archive, 'scan-b2', []],
    ] as const) {
      const scan = await api.stubLibraryImportScanJob(folder.id, name)
      if (name === 'scan-a') await openLibraryImport(page, api)
      if (name === 'scan-b') await folderSelect(page).selectOption(String(archive.id))
      await startScan(page, api, name)
      scan.finish([...items])
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                JSON.parse(localStorage.getItem('listenarr.libraryImport.scanTask') ?? 'null')
                  ?.status,
            ),
          jobEnd,
        )
        .toBe('done')
    }
    // The server's saved results of a folder are those of its last completed scan
    await api.stubLibraryImportSavedResults(incoming.id, [incomingBook], 'savedIncomingScanned')
    await expect(cogButton(page).locator('.notification-badge')).toBeVisible()

    await page.goto('/jobs')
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

    await page.goto(`/library-import?rootFolder=${incoming.id}`)
    await expect(page.locator('.import-row', { hasText: 'Found Book' })).toBeVisible()
    await openHistory(page)
    await expect(historyLines(page)).toHaveCount(2)
    await expect(historyLines(page).getByTestId('job-phase')).toHaveText(['Finished', 'Finished'])
  })

  test('a newer scan of the same folder makes the older one stale on the Jobs page', async ({
    page,
    api,
  }) => {
    // Signed in: the app's authenticated start restores the session's scans on any page
    await api.stubAccount(signedIn)
    const first = await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    first.finish([])
    await expect(page.getByText('All files are in your library')).toBeVisible(jobEnd)
    // The latest stub answers first: the second click starts the second job
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a2')
    await startScan(page, api, 'scan-a2')
    // Replaced during use, the older scan still counts
    const cog = page.getByTestId('jobs-menu')
    await expect(cog.locator('.notification-badge')).toHaveText('2')

    await page.goto('/jobs')
    // Seen on the Jobs page: read
    await expect(cog.locator('.notification-badge')).toHaveCount(0)
    const rows = page.getByTestId('job-row').filter({ hasText: 'Scan root dir: /incoming' })
    await expect(rows).toHaveCount(2)
    await expect(
      rows.getByTestId('job-action').filter({ hasText: 'Follow job progress' }),
    ).toBeEnabled()
    const stale = rows.getByTestId('job-action').filter({ hasText: 'See job results' })
    await expect(stale).toBeDisabled()
    // The tooltip is on the button's wrapper: a disabled button shows none in every browser
    const staleWrap = rows.locator('.job-action-wrap').filter({
      has: page.getByTestId('job-action').filter({ hasText: 'See job results' }),
    })
    await expect(staleWrap).toHaveAttribute(
      'title',
      /replaced by a more recent scan of the same folder/,
    )

    // The page separates the phases, and tags each job
    await expect(page.getByTestId('jobs-section')).toHaveText(['In progress (1)', 'Stale (1)'])
    await expect(rows.getByTestId('job-phase')).toHaveText(['In progress', 'Stale'])

    // The cog lists the stale scan under its own header
    await cogButton(page).click()
    await expect(cog.locator('.notification-section-header')).toHaveText(['In progress', 'Stale'])
  })

  test('Settings > Scan for unmatched files asks before replacing a running scan', async ({
    page,
    api,
  }) => {
    await api.stubLibraryImportScanJob(incoming.id, 'scan-a')
    await openLibraryImport(page, api)
    await startScan(page, api, 'scan-a')
    await expect(scanningPanel(page)).toBeVisible()

    await page.goto('/settings#rootfolders')
    await page
      .locator('.folder-card', { hasText: 'Archive' })
      .locator('[data-cy="scan-unmatched"]')
      .click()

    await expect(page).toHaveURL(/\/library-import/)
    await expect(replaceScanModal(page)).toContainText('Incoming')
    await expect(replaceScanModal(page)).toContainText('start a new one of Archive')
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
