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
import { getActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToast } from '@/services/toastService'
import {
  completed,
  disposeStores,
  nextJobExternalIds,
  resetHarness,
  running,
  scanEnds,
  serverSays,
} from './support/libraryImportScanHarness'
import {
  anotherBrowserCompletes,
  hideTab,
  pageShowingFolder1,
  revealOff,
  revealOn,
} from './support/libraryImportNewerResultsHelpers'

vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

// A reveal line that is still on its way when the user starts a scan: the wheel takes the area, and
// the old line must not come back when the wheel ends
describe('the results area, after the wheel of a scan started during a reveal', () => {
  beforeEach(() => {
    resetHarness()
    revealOn()
    useToast().toasts.splice(0)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    revealOff()
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  it('does not show the earlier line again when the scan ends unseen', async () => {
    const store = await pageShowingFolder1()
    anotherBrowserCompletes()
    await vi.waitFor(() => expect(store.resultsReveal.revealing).toBe(true))
    nextJobExternalIds('own-1')
    serverSays(running)
    await store.triggerScan(1)
    await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    expect(store.resultsReveal.pending).toBe(true)

    // Nobody sees the tab when the scan ends: no line of its own
    hideTab()
    serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/C.mp3'))
    scanEnds('own-1')

    await vi.waitFor(() => expect(store.resultsReveal.pending).toBe(false))
    expect(store.resultsReveal.revealText).toBeNull()
    expect(store.resultsReveal.revealing).toBe(false)
  })
})
