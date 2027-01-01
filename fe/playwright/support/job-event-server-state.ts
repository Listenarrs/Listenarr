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
import type { Request } from '@playwright/test'
import type { LibraryImportUnmatchedFile } from './api-stubs.js'
import {
  EVENT_REPLAY_LIMIT,
  type EventPusher,
  type Note,
  type Scan,
} from './job-event-server-model.js'

// What the server stub of the job events holds, and the controls over its connections: the base of the
// server (job-event-server.ts), which adds the scans the test stubs and the commands the app posts

export class JobEventServerState {
  protected boot = Date.now()
  protected count = 0
  protected readonly scans: Scan[] = []
  protected readonly pending: Scan[] = []
  protected readonly hubs = new Set<EventPusher>()
  protected readonly buffer: Array<{ eventId: string; envelope: unknown; lost: boolean }> = []
  /** The events being told to the pages, one after another: the order the controls were called in. */
  protected pushes: Promise<void> = Promise.resolve()
  /** Commands the server is working on (a command the test holds back on purpose is not). A query is answered at once; the page's request for it is counted by `requestsOpen`. */
  protected working = 0
  protected quiet: Array<() => void> = []
  /** Requests of the page to the job event service that have no answer yet. */
  protected requestsOpen = 0
  /**
   * Answers the test holds back on purpose, now, each with the request it answers: that request stays
   * open. One the page gives up (its timeout, a closed page) is no longer held, as its request is closed.
   */
  protected readonly holds = new Set<{ request: Request | undefined }>()
  /** What each folder's saved results say, and the folders whose saved results the server dropped. */
  readonly saved = new Map<
    number,
    { items: LibraryImportUnmatchedFile[]; lastScannedAt: string; warnings?: string[] }
  >()
  readonly savedResultsDropped = new Set<number>()
  readonly paths = new Map<number, string>()
  /** The alias a folder's saved results are recorded under. */
  readonly savedAliases = new Map<number, string>()
  /** The server does not answer: every command and query fails. */
  unreachable = false
  /** The list of the scans fails (the other queries answer): a page cannot resync. */
  listFailing = false
  /** The latest event the list names while it is frozen (null: the server had none), else undefined. */
  protected frozenListedLatest: string | null | undefined = undefined
  /** How many events a page may miss and still replay them: the limit the server announces. */
  eventReplayLimit = EVENT_REPLAY_LIMIT
  /** The hubs that are told nothing: their page misses the events (the buffer still holds them). */
  protected readonly muted = new Set<EventPusher>()
  /** The commands that reached the server, answered or not (a request to an unreachable one counts). */
  commandsReceived = 0
  /** The ids a cancel or a fail named before any start of them arrived: a start of one is refused as ended. */
  protected readonly recordedBeforeStart = new Map<
    string,
    { status: 'Canceled' | 'Failed'; errorReason: string | null; scanId?: string }
  >()
  /** The page's own browser, as the first command of a page says it. */
  protected ownBrowserId: string | null = null

  constructor(protected readonly note: Note) {}

  /** The server's boot: the first part of every event id it sends. */
  get bootTimestamp() {
    return this.boot
  }

  /** The events the server has sent so far (the controls send theirs a moment after they are called). */
  get eventCount() {
    return this.count
  }

  /**
   * Resolves once the server has nothing going on: no command or query being answered and every event
   * told to the pages. A test waits for it before it moves a page's clock, so the page's next timer is
   * armed on what the server did, not on how fast it did it.
   */
  async idle(): Promise<void> {
    for (;;) {
      const pushes = this.pushes
      await pushes
      if (pushes !== this.pushes) continue
      if (this.working === 0 && this.requestsOpen <= this.holds.size) return
      await new Promise<void>((resolve) => this.quiet.push(resolve))
    }
  }

  /**
   * The server lost the events of these counts (from, up to but not including `to`), as when its queue
   * overflowed: a replay that holds one is refused (events_unavailable).
   */
  loseEvents(from: number, to = Number.MAX_SAFE_INTEGER) {
    for (const entry of this.buffer) {
      const count = Number(entry.eventId.split('-')[1])
      if (count >= from && count < to) entry.lost = true
    }
  }

  // Work on a command: counted until its reply is made
  protected async countedWork<T>(work: () => Promise<T>): Promise<T> {
    this.working++
    try {
      return await work()
    } finally {
      this.working--
      this.wake()
    }
  }

  protected wake() {
    this.quiet.splice(0).forEach((resolve) => resolve())
  }

  /** The page sent a request to the job event service, or got its answer (or none): idle waits for them. */
  requestOpened() {
    this.requestsOpen++
  }

  requestClosed(request: Request) {
    for (const hold of this.holds) if (hold.request === request) this.holds.delete(hold)
    this.requestsOpen--
    this.wake()
  }

  // An answer the test holds back on purpose is not work: idle does not wait for it
  protected async held<T>(until: Promise<T> | undefined, request?: Request): Promise<void> {
    if (!until) return
    const hold = { request }
    this.working--
    this.holds.add(hold)
    this.wake()
    try {
      await until
    } finally {
      this.holds.delete(hold)
      this.working++
    }
  }

  /** The id of the server's latest event. */
  get latestEventIdNow() {
    return this.latestEventId()
  }

  /**
   * From now on the list names the latest event it has now, though its scans go on being the current
   * ones: the state of a server that lists what an event ago, for a page that holds a later event.
   */
  freezeListedLatestEventId() {
    this.frozenListedLatest = this.latestEventId()
  }

  unfreezeListedLatestEventId() {
    this.frozenListedLatest = undefined
  }

  /** Stops telling a page's hub the events: the page misses them, as in a frozen or disconnected tab. */
  mute(pusher: EventPusher) {
    this.muted.add(pusher)
  }

  unmute(pusher: EventPusher) {
    this.muted.delete(pusher)
  }

  attach(pusher: EventPusher) {
    this.hubs.add(pusher)
  }

  protected scanOf(id: string) {
    return this.scans.find((scan) => scan.id === id || scan.joinedIds.has(id))
  }

  protected latestEventId() {
    return this.buffer.at(-1)?.eventId ?? null
  }
}
