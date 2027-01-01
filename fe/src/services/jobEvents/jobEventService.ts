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
import { reactive } from 'vue'
import {
  DEFAULT_EVENT_REPLAY_LIMIT,
  HELD_EVENTS_LIMIT,
  KNOWN_EVENTS_LIMIT,
  MAX_RETRY_AFTER_MS,
  REQUEST_RESEND_DELAYS_MS,
} from '@/services/jobEvents/jobEventConstants'
import { catchUpType } from '@/services/jobEvents/jobEventCatchUp'
import { compareJobEventIds, parseJobEventId } from '@/services/jobEvents/jobEventId'
import { startPeriodicCheck } from '@/services/jobEvents/jobEventPeriodicCheck'
import { forgetSeries, resyncOutOfSyncTypes, resyncType } from '@/services/jobEvents/jobEventResync'
import {
  JOB_EVENT_OVERFLOW,
  JobEventRequestError,
  type JobEventEnvelope,
  type JobEventId,
  type JobTypeHandler,
  type LatestAnswer,
} from '@/services/jobEvents/jobEventTypes'
import type {
  JobEventServiceDeps,
  ServiceContext,
  SyncStatus,
  TypeState,
} from '@/services/jobEvents/jobEventState'

// The job event service of a tab: the one listener for the server's job events, the one path for its
// commands and queries. It tells its stores nothing it is not sure of: an event is applied only when it is
// the next one of its type; a gap is caught up, a doubt is resynced

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

// An event is read only when it has what the table needs
function readEnvelope(raw: unknown): JobEventEnvelope | null {
  if (!isObject(raw)) return null
  if (typeof raw.jobType !== 'string' || !parseJobEventId(raw.eventId)) return null
  return raw as unknown as JobEventEnvelope
}

export function createJobEventService(deps: JobEventServiceDeps) {
  const status = reactive<SyncStatus>({ outOfSync: false, trying: null })
  const types = new Map<string, TypeState>()
  const replayLimit = { value: DEFAULT_EVENT_REPLAY_LIMIT }
  // Moves at every stop: what began before it must not write state after it
  let epoch = 0
  const unsubscribers: Array<() => void> = []

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  // A request with no answer (the network, a timeout, a 5xx, a 408 or 429) is sent again at the resend
  // delays (a 429's Retry-After given in seconds counts; one given as an HTTP date is not read, and the
  // fixed delays apply), then given up. A refusal is final. Commands are idempotent by their job, so resending is harmless
  async function withResend<T>(
    jobType: string,
    request: string,
    send: (resend: boolean) => Promise<T>,
  ): Promise<T> {
    const startedAtEpoch = epoch
    for (let sent = 0; ; sent++) {
      try {
        return await send(sent > 0)
      } catch (error) {
        if (!(error instanceof JobEventRequestError)) throw error
        if (!error.isRetryable) {
          deps.log.debug(
            `[jobEvents] ${jobType}: ${request} is final, not sent again: ${error.message}`,
            { status: error.status, code: error.code },
          )
          throw error
        }
        if (sent >= REQUEST_RESEND_DELAYS_MS.length) throw error
        // At least what the server asked for, as long as the cap allows
        const asked = Math.min(error.retryAfterMs ?? 0, MAX_RETRY_AFTER_MS)
        await sleep(Math.max(REQUEST_RESEND_DELAYS_MS[sent]!, asked))
        // The user signed out while it waited: the request is theirs, not the next user's
        if (epoch !== startedAtEpoch)
          throw new JobEventRequestError(
            'The request was dropped: the service stopped',
            null,
            undefined,
            true,
          )
      }
    }
  }

  function ask<T>(jobType: string, query: string, payload: unknown): Promise<T> {
    return withResend(jobType, query, () =>
      deps.transport.query({ jobType, query, payload }),
    ) as Promise<T>
  }

  function command<T>(jobType: string, name: string, payload: unknown): Promise<T> {
    // Both ids, always, from here: no store adds them and none can forget them
    return withResend(jobType, name, (resend) =>
      deps.transport.command({
        browserId: deps.browserId(),
        sessionId: deps.sessionId(),
        jobType,
        command: name,
        payload,
        resend,
      }),
    ) as Promise<T>
  }

  function remember(state: TypeState, event: JobEventEnvelope) {
    state.known.set(event.eventId, event.jobExternalId)
    if (state.known.size > KNOWN_EVENTS_LIMIT) {
      const oldest = state.known.keys().next().value
      if (oldest !== undefined) state.known.delete(oldest)
    }
  }

  function apply(state: TypeState, event: JobEventEnvelope, id: JobEventId) {
    try {
      state.handler.applyEvent(event)
    } catch (error) {
      // A store that throws may leave a partial state: the type is fetched again
      deps.log.error(
        `[jobEvents] ${state.jobType}: a store failed to apply ${event.eventId}`,
        error,
      )
      void resyncType(context, state, 'a store failed to apply an event')
      return
    }
    state.last = id
    remember(state, event)
  }

  type Verdict = 'apply' | 'drop' | 'gap' | 'inconsistent' | 'newBoot' | 'first'

  // The event table
  function classify(state: TypeState, event: JobEventEnvelope, id: JobEventId): Verdict {
    if (!state.last) return id.count === 0 ? 'apply' : 'first'
    if (id.boot > state.last.boot) return 'newBoot'
    if (id.boot < state.last.boot) return 'drop'
    if (state.known.has(event.eventId))
      return state.known.get(event.eventId) === event.jobExternalId ? 'drop' : 'inconsistent'
    if (id.count === state.last.count + 1) return 'apply'
    return id.count > state.last.count + 1 ? 'gap' : 'drop'
  }

  function hold(state: TypeState, event: JobEventEnvelope) {
    state.held.push(event)
    if (state.held.length <= HELD_EVENTS_LIMIT) return
    if (state.outOfSync) {
      // The next resync replaces the state anyway: the newest are the ones to keep
      state.held.shift()
      return
    }
    if (state.busy === 'resync') {
      state.held = []
      state.resyncAgain = true
      return
    }
    state.held = []
    void resyncType(context, state, 'the held events filled up')
  }

  function process(state: TypeState, event: JobEventEnvelope) {
    if (state.busy || state.outOfSync) {
      hold(state, event)
      return
    }
    const id = parseJobEventId(event.eventId)!
    switch (classify(state, event, id)) {
      case 'apply':
        apply(state, event, id)
        break
      case 'drop':
        break
      case 'inconsistent':
        deps.log.error(
          `[jobEvents] ${state.jobType}: ${event.eventId} is known for another job: resyncing`,
        )
        hold(state, event)
        void resyncType(context, state, 'an inconsistent event id')
        break
      case 'newBoot':
        hold(state, event)
        resyncAll('the server restarted')
        break
      case 'first':
      case 'gap':
        hold(state, event)
        void (state.last ? catchUpType(context, state) : firstSync(state))
        break
    }
  }

  // Plays events in id order (a replay, the held ones): false when a gap is left, which the caller
  // resyncs. An event already known or older is dropped
  function playInOrder(state: TypeState, events: JobEventEnvelope[]): boolean {
    const ordered = events
      .map((event) => ({ event, id: parseJobEventId(event.eventId) }))
      .filter((entry): entry is { event: JobEventEnvelope; id: JobEventId } => entry.id !== null)
      .sort((a, b) => compareJobEventIds(a.id, b.id))
    let complete = true
    for (const { event, id } of ordered) {
      const verdict = state.last ? classify(state, event, id) : 'first'
      if (verdict === 'apply') apply(state, event, id)
      else if (verdict !== 'drop') complete = false
    }
    return complete
  }

  // A tab with no event applied yet asks the latest, then fetches everything: a replay needs an event
  // to start after
  // The connection answering while it waits for the latest does not start a second one: its own fetch of
  // everything would absorb the events between the two, told to no store
  let firstSyncing = new WeakSet<TypeState>()
  async function firstSync(state: TypeState) {
    if (state.busy || firstSyncing.has(state)) return
    firstSyncing.add(state)
    const startedAtEpoch = epoch
    try {
      const latest = await ask<LatestAnswer>(state.jobType, 'latest', {})
      if (startedAtEpoch === epoch) replayLimit.value = latest.eventReplayLimit
    } catch {
      // The resync below asks again, with its retries
    }
    if (startedAtEpoch !== epoch) return
    firstSyncing.delete(state)
    await resyncType(context, state, 'no event applied yet')
  }

  function resyncAll(reason: string) {
    for (const state of types.values()) void resyncType(context, state, reason)
  }

  function catchUpAll() {
    for (const state of types.values()) {
      if (state.outOfSync) continue
      void (state.last ? catchUpType(context, state, { fromLast: true }) : firstSync(state))
    }
  }

  function receive(eventName: string, raw: unknown) {
    const event = readEnvelope(raw)
    if (!event) {
      deps.log.warn(`[jobEvents] dropped an unreadable ${eventName} event`)
      return
    }
    const state = types.get(event.jobType)
    if (!state) return
    if (eventName === JOB_EVENT_OVERFLOW) {
      void resyncType(context, state, 'the server dropped events')
      return
    }
    process(state, event)
  }

  const context: ServiceContext = {
    deps,
    types,
    status,
    replayLimit,
    epoch: () => epoch,
    ask,
    sleep,
    process,
    playInOrder,
    hold,
    catchUp: (state, options) => catchUpType(context, state, options),
    resync: (state, reason) => resyncType(context, state, reason),
    resyncAll,
    isFirstSyncing: (state) => firstSyncing.has(state),
  }

  function registerType(jobType: string, handler: JobTypeHandler) {
    types.set(jobType, {
      jobType,
      handler,
      last: null,
      known: new Map(),
      held: [],
      busy: null,
      resyncAgain: false,
      resyncTimes: [],
      outOfSync: false,
    })
  }

  // Listens to the source and starts the periodic check; the types are synced for the first time. Starting
  // a started service does nothing
  let started = false
  function start() {
    if (started) return
    started = true
    unsubscribers.push(
      deps.source.onEvent(receive),
      deps.source.onConnected(() => {
        if ([...types.values()].some((state) => state.outOfSync)) resyncOutOfSyncTypes(context)
        else catchUpAll()
      }),
      startPeriodicCheck(context),
      listenForTabShown(),
    )
    catchUpAll()
  }

  // A tab shown again may have missed events while it was hidden: it catches up at once
  function listenForTabShown(): () => void {
    if (typeof document === 'undefined') return () => undefined
    const onVisibilityChange = () => {
      if (deps.isVisible()) tabShown()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }

  // Stopped (the user signed out): what happened meanwhile is not known, so a start syncs from scratch
  function stop() {
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe())
    started = false
    epoch++
    firstSyncing = new WeakSet()
    for (const state of types.values()) {
      forgetSeries(state)
      state.last = null
      state.held = []
      state.known.clear()
      state.busy = null
      state.resyncAgain = false
      state.resyncTimes = []
      state.outOfSync = false
      state.handler.onStop?.()
    }
    status.outOfSync = false
    status.trying = null
  }

  // The tab shown again: events may have been missed
  function tabShown() {
    catchUpAll()
  }

  return {
    status,
    registerType,
    start,
    stop,
    command,
    query: ask,
    tabShown,
    // Sync now: a new series of tries for the types that gave up
    syncNow: () => resyncOutOfSyncTypes(context),
    // A store that doubts its state asks for a new fetch of it
    requestResync: (jobType: string, reason: string) => {
      const state = types.get(jobType)
      if (state) void resyncType(context, state, reason)
    },
    // Only for tests
    stateOf: (jobType: string) => types.get(jobType),
  }
}

export type JobEventService = ReturnType<typeof createJobEventService>
