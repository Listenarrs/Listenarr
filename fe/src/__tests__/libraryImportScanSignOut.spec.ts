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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'
import {
  deferred,
  disposeStores,
  newStore,
  nextJobExternalIds,
  refusal,
  resetHarness,
  sentCommands,
  server,
} from './support/libraryImportScanHarness'

vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

const signOut = () => server.handler!.onStop?.()
// What the service tells a request it dropped when the user signed out while it waited to be sent again
const droppedBySignOut = () => new Error('The request was dropped: the service stopped')

describe('the starts of a Library Import scan when the user signs out', () => {
  beforeEach(resetHarness)
  afterEach(() => disposeStores(getActivePinia()))

  it('forgets a start the previous user made and a failed one', async () => {
    server.commandAnswers.set('start', () => {
      throw refusal('folder_busy', 'Folder busy')
    })
    const store = await newStore()
    await store.triggerScan(1)
    expect(store.scanTask).toMatchObject({ status: 'failed' })

    signOut()

    expect(store.scanTask).toBeNull()
    expect(store.scanTaskActive).toBe(false)
  })

  it('forgets a start still waiting for its answer', async () => {
    server.commandAnswers.set('start', () => deferred<unknown>().promise)
    const store = await newStore()
    void store.triggerScan(1)
    await flushPromises()
    expect(store.scanTask).toMatchObject({ status: 'starting' })

    signOut()

    expect(store.scanTask).toBeNull()
  })

  it('ends a start the sign-out dropped without a word: no failure shown, nobody told', async () => {
    const answer = deferred<unknown>()
    server.commandAnswers.set('start', () => answer.promise)
    server.commandAnswers.set('fail', () => ({}))
    const store = await newStore()
    const started = store.triggerScan(1)
    await flushPromises()

    signOut()
    answer.reject(droppedBySignOut())
    await started
    await flushPromises()

    expect(store.scanTask).toBeNull()
    expect(sentCommands('fail')).toEqual([])
  })

  it("does not end the next user's start with the end of the previous one", async () => {
    const first = deferred<unknown>()
    server.commandAnswers.set('start', () => first.promise)
    const store = await newStore()
    nextJobExternalIds('job-1', 'job-2')
    const started = store.triggerScan(1)
    await flushPromises()
    signOut()
    server.commandAnswers.set('start', () => deferred<unknown>().promise)
    void store.triggerScan(1)
    await flushPromises()

    first.reject(droppedBySignOut())
    await started
    await flushPromises()

    expect(store.scanTask).toMatchObject({ jobExternalId: 'job-2', status: 'starting' })
  })
})
