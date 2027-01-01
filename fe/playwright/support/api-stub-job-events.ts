import type { Page, Request } from '@playwright/test'
import { ApiStubsCore } from './api-stub-core.js'
import type { LibraryImportUnmatchedFile } from './api-fixtures.js'
import {
  JobEventServer,
  type LibraryImportScanJob,
  type LibraryImportScanJobOptions,
} from './job-event-server.js'
import {
  goToAndSync,
  routeJobEventHub,
  type JobEventHub,
} from '../frontend-integration/support/job-event-hub.js'

/** The stubs of the server's job event service (scans, saved results, the hub of each page). */
export class JobEventStubs extends ApiStubsCore {
  /**
   * What the server's folder results query answers for a folder: its saved results, and when the scan
   * they come from finished (a newer scan has a later one). The alias records each ask.
   */
  stubLibraryImportSavedResults(
    rootFolderId: number,
    items: LibraryImportUnmatchedFile[],
    alias = 'savedLibraryImportResults',
    warnings?: string[],
    lastScannedAt = '2026-01-01T00:00:00Z',
  ) {
    this.declare(alias)
    this.jobEvents.savedAliases.set(rootFolderId, alias)
    this.jobEvents.saved.set(rootFolderId, { items, lastScannedAt, warnings })
    return this.stubJobEventServer()
  }

  /** The server restarted: it holds no results for the folder any more (its saved results answer empty). */
  serverLosesResults(rootFolderId: number) {
    this.jobEvents.savedResultsDropped.add(rootFolderId)
  }

  /** A scan that completes with these items as soon as the page starts it. */
  async stubLibraryImportScan(rootFolderId: number, items: LibraryImportUnmatchedFile[]) {
    await this.stubJobEventServer()
    this.declare('startLibraryImportScan')
    await this.jobEvents.addScan(rootFolderId, '', { finishAtStartWith: items })
  }

  /** The server's job event service: the scans it holds, the events it sends every routed page. */
  readonly jobEvents = new JobEventServer((alias, request, reply) =>
    this.record(alias, request, reply),
  )
  private jobEventsStubbed: Promise<void> | null = null

  /**
   * Routes the server's commands and queries, and the hub of this page: once per test. Another page of
   * the test (a second tab) is given its hub with `connectPage`.
   */
  stubJobEventServer(): Promise<void> {
    this.jobEventsStubbed ??= (async () => {
      await this.register('POST', '**/api/v1/job-events/commands', undefined, (request) =>
        this.jobEvents.command(request),
      )
      await this.register('POST', '**/api/v1/job-events/queries', undefined, (request) =>
        this.jobEvents.query(request),
      )
      this.declare('getLibraryImportScanJobs')
      await this.connectPage(this.page)
    })()
    return this.jobEventsStubbed
  }

  /**
   * Opens a page of the app and waits until it has fetched the server's scans: what the server does
   * from then on reaches it as events. (A change made before is part of the list it fetches, and is no
   * news.)
   */
  async gotoSynced(page: Page, url: string) {
    await this.stubJobEventServer()
    if (!this.connectedPages.has(page)) await this.connectPage(page)
    await goToAndSync(page, url, this.hubOf(page))
  }

  /** Gives a page of the test its hub: it is told every event the server sends from now on. */
  async connectPage(page: Page) {
    this.connectedPages.add(page)
    this.watchRequests(page)
    const hub = await routeJobEventHub(page)
    this.hubs.set(page, hub)
    this.jobEvents.attach(hub)
  }

  // The page's requests to the job event service, open or answered: the server is not idle while one
  // is on its way or unanswered (a request of an answer the test holds back is not waited for)
  private watchRequests(page: Page) {
    const open = new Set<Request>()
    const counts = (request: Request) => request.url().includes('/job-events/')
    page.on('request', (request) => {
      if (!counts(request)) return
      open.add(request)
      this.jobEvents.requestOpened()
    })
    const closed = (request: Request) => {
      if (!open.delete(request)) return
      this.jobEvents.requestClosed(request)
    }
    page.on('requestfinished', closed)
    page.on('requestfailed', closed)
    // A closed page answers nothing more: what it still had open is closed with it
    page.on('close', () => [...open].forEach(closed))
  }

  /** The hub of a page the test connected: what `jobEvents.mute` and `unmute` take. */
  hubOf(page: Page) {
    const hub = this.hubs.get(page)
    if (!hub) throw new Error('This page has no job event hub: open it with gotoSynced')
    return hub
  }

  private readonly hubs = new WeakMap<Page, JobEventHub>()

  private readonly connectedPages = new WeakSet<Page>()

  /**
   * A Library Import scan the test moves through the server's states (see `LibraryImportScanJob`): it
   * runs until the test ends it. The page names a scan with a UUID it makes: the stub takes the first
   * new one sent to start a scan of its folder. Of several stubs of one folder, the one registered last
   * is the first to take a start.
   * Aliases end with the stub's name, so several scans can run in one test:
   * `startLibraryImportScan-<name>`, `getLibraryImportScanResults-<name>`,
   * `cancelLibraryImportScan-<name>`, `failLibraryImportScan-<name>`,
   * `acknowledgeLibraryImportScan-<name>`, and `getLibraryImportScanJobs` for the server's list.
   */
  async stubLibraryImportScanJob(
    rootFolderId: number,
    name: string,
    options: LibraryImportScanJobOptions = {},
  ): Promise<LibraryImportScanJob> {
    await this.stubJobEventServer()
    for (const base of [
      'startLibraryImportScan',
      'getLibraryImportScanResults',
      'cancelLibraryImportScan',
      'failLibraryImportScan',
      'acknowledgeLibraryImportScan',
    ])
      this.declare(`${base}-${name}`)
    this.declare('getLibraryImportScanJobs')
    return this.jobEvents.addScan(rootFolderId, name, options)
  }
}
