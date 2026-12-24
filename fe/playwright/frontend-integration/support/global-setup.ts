import { chromium, type FullConfig } from '@playwright/test'
import { ApiStubs } from '../../support/api-stubs.js'
import { cleanCoverage } from '../../support/coverage.js'
import { frontendIntegrationCoverage } from './coverage.js'

// The routes the specs open. Vite's dev server compiles a module the first time a page asks for it, which
// takes seconds on a loaded machine (a CI runner too): visiting each route once, before any test, makes the
// first tests of a run find the server as warm as the last ones
const WARM_UP_ROUTES = [
  '/',
  '/audiobooks?group=books',
  '/library-import',
  '/jobs',
  '/activity',
  '/settings',
  '/wanted',
  '/add-new',
  '/downloads',
  '/audiobooks/1',
]
// A page is warm once its module requests are done: no network activity for this long
const WARM_UP_PAGE_TIMEOUT_MS = 60_000

async function warmUpDevServer(baseURL: string) {
  const started = Date.now()
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ baseURL })
    // The API answered by the same stubs as the tests', so the pages mount and import what they show
    await new ApiStubs(page).stubIntegrationDefaults()
    for (const route of WARM_UP_ROUTES) {
      // Warming is a help, not a check: a page that does not settle is said, and the run goes on
      try {
        await page.goto(route)
        await page.waitForLoadState('networkidle', { timeout: WARM_UP_PAGE_TIMEOUT_MS })
      } catch (problem) {
        console.warn(`Warm-up: ${route} did not settle: ${String(problem).split('\n')[0]}`)
      }
    }
  } finally {
    await browser.close()
  }
  console.log(
    `Dev server warmed up on ${WARM_UP_ROUTES.length} routes in ${((Date.now() - started) / 1000).toFixed(1)} s`,
  )
}

// Before the first test: the dev server warmed up, and an empty coverage cache when collecting coverage.
export default async function globalSetup(config: FullConfig) {
  if (process.env.LISTENARR_COVERAGE === '1') cleanCoverage(frontendIntegrationCoverage)
  const baseURL = config.projects[0]?.use.baseURL
  if (!baseURL) throw new Error('The frontend integration config has no baseURL to warm up')
  await warmUpDevServer(baseURL)
}
