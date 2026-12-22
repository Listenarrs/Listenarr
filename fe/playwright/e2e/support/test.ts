import {
  test as base,
  expect,
  type APIRequestContext,
  type Page,
  type Response,
} from '@playwright/test'
import { withPageCoverage } from '../../support/coverage.js'
import { antiforgeryHeaders, restoreSeed } from '../../support/docker-stack.js'
import { e2eCoverage } from './coverage.js'

export type RootFolder = { id: number; name: string; path: string; isDefault?: boolean }

/** Requests a test sends to the app itself (through the dev server's proxy), around what it does in the browser. */
export class ListenarrApi {
  constructor(private readonly request: APIRequestContext) {}

  async get<T>(path: string): Promise<T> {
    const response = await this.request.get(path)
    expect(response.ok(), `GET ${path}: ${response.status()} ${await response.text()}`).toBe(true)
    return (await response.json()) as T
  }

  async send(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    data?: unknown,
    expectedStatus?: number,
  ) {
    const headers = await antiforgeryHeaders(this.request)
    const response = await this.request.fetch(path, { method, data, headers })
    const message = `${method} ${path}: ${response.status()} ${await response.text()}`
    if (expectedStatus === undefined) expect(response.ok(), message).toBe(true)
    else expect(response.status(), message).toBe(expectedStatus)
    return response
  }

  rootFolders() {
    return this.get<RootFolder[]>('/api/v1/rootfolders')
  }

  async rootFolder(name: string) {
    const folder = (await this.rootFolders()).find((candidate) => candidate.name === name)
    if (!folder) throw new Error(`The seeded root folder '${name}' is missing.`)
    return folder
  }

  library() {
    return this.get<LibraryBook[]>('/api/v1/library')
  }

  book(id: number) {
    return this.get<LibraryBook>(`/api/v1/library/${id}`)
  }
}

export type LibraryBook = {
  id: number
  title?: string
  asin?: string
  authors?: string[]
  monitored?: boolean
  basePath?: string
  filePath?: string
  fileCount?: number
  files?: { path?: string }[]
}

export const test = base.extend<{
  seededStack: void
  jsCoverage: void
  listenarr: ListenarrApi
  placementWorkers: boolean
}>({
  placementWorkers: [false, { option: true }],
  // Every test starts from the seeded database and files.
  seededStack: [
    async ({ placementWorkers }, use) => {
      await restoreSeed({ placementWorkers })
      await use()
    },
    { auto: true, timeout: 180_000 },
  ],
  // V8 coverage of every page the test loads (LISTENARR_COVERAGE=1).
  jsCoverage: [async ({ page }, use) => withPageCoverage(page, e2eCoverage, use), { auto: true }],
  listenarr: async ({ request }, use) => {
    await use(new ListenarrApi(request))
  },
})

export { expect }

// What the page asks the job event service when it opens a folder: the folder's saved results, or the start
// of the scan the address asks for (the page speaks to the server only through POST job-events/...)
function asksFolderOrStartsScan(response: Response) {
  const request = response.request()
  if (request.method() !== 'POST') return false
  const { pathname } = new URL(response.url())
  const sent = JSON.parse(request.postData() ?? '{}')
  if (pathname.endsWith('/api/v1/job-events/queries')) return sent.query === 'folderResults'
  if (pathname.endsWith('/api/v1/job-events/commands')) return sent.command === 'start'
  return false
}

/**
 * The Library Import page, open on its default root folder (E2E Import) or the one the query asks for,
 * once it has loaded that folder's saved results (or started the scan the query asks for).
 */
export async function openLibraryImport(page: Page, query = '') {
  const loaded = page.waitForResponse(asksFolderOrStartsScan)
  await page.goto(`/library-import${query}`)
  await loaded
  await expect(page.getByRole('heading', { name: 'Library Import' })).toBeVisible()
}

/** The row of the book in that folder (the last part of its folder in tests/Fixtures/Audiobooks/import-folders.json: `folder.Princess`). */
export const importRow = (page: Page, folder: string) =>
  page
    .locator('.import-row')
    .filter({ has: page.locator('.file-path', { hasText: `/${folder}/` }) })

/** The folder of each row, in the order the table shows them. */
export async function rowFolders(page: Page) {
  const paths = await page.locator('.import-row .file-path').allTextContents()
  return paths.map((path) => path.trim().split('/').slice(-2, -1)[0])
}

export const scanButton = (page: Page) => page.getByTestId('scan-button')
export const startMatchingButton = (page: Page) =>
  page.locator('.footer-center button', { hasText: 'Start Matching' })
export const importButton = (page: Page) => page.locator('.footer-right button')

/** The current scan, as the Library Import page names it: its id and status, or null. */
async function currentScan(page: Page): Promise<{ id: string; status: string } | null> {
  const section = page.locator('.scan-section')
  const id = await section.getAttribute('data-scan-id')
  return id ? { id, status: (await section.getAttribute('data-scan-status')) ?? '' } : null
}

/**
 * Scans the selected root folder and waits for the scan to end. The Scan button stays the same
 * while a scan runs: the end is that of the new scan the page names. The statuses it waits for are
 * the server's final ones the scan itself ends with (a scan the server replaced or forgot is an
 * older scan, never the one just started). A scan that waits for the user (another scan of the
 * stack is running) is no end: it fails at once instead of timing out. The caller says which end it
 * expects: a scan that ends otherwise fails the test at once with the status it ended with. It returns
 * once the reveal of the results is over, when they can be used.
 */
export type ScanEnd = 'done' | 'failed' | 'canceled'

export async function scan(page: Page, expected: ScanEnd[]) {
  const before = (await currentScan(page))?.id
  await scanButton(page).click()
  let ended: string | null = null
  await expect
    .poll(
      async () => {
        if (await page.getByTestId('waiting-modal').isVisible())
          throw new Error('The scan waits for the user: another scan is running on the server')
        const task = await currentScan(page)
        ended = task && task.id !== before ? task.status : null
        return ended !== null && ['done', 'failed', 'canceled'].includes(ended)
      },
      { timeout: 60_000 },
    )
    .toBe(true)
  expect(expected, `the scan ended ${ended}`).toContain(ended)
  // The results are out of reach (inert) while their reveal plays: the scan is over for a test once
  // the user can use them (drag a column, click a row)
  await expect(page.locator('.results-reveal-content[inert]')).toHaveCount(0)
}
