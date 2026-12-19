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
import { flushPromises } from '@vue/test-utils'
import { getActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToast } from '@/services/toastService'
import { returnHoldMs } from '@/utils/resultsReveal'
import {
  deferred,
  disposeStores,
  getSavedUnmatchedFiles,
  resetHarness,
  unmatchedFile,
} from './support/libraryImportScanHarness'
import {
  anotherBrowserCompletes,
  hideTab,
  NEWER_AT,
  paths,
  REVEAL_FADE_MS,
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

// A reveal that starts while a wheel is still up (the folder is being loaded again, slowly): the line
// is readable for its whole hold once the wheel is gone, not for what is left of it
describe('the results area, a reveal that starts under a wheel', () => {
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

  it('holds the line for the whole return hold after the wheel of a slow load ends', async () => {
    const store = await pageShowingFolder1()
    // The change lands while nobody looks; the user comes back, and the line starts
    hideTab()
    anotherBrowserCompletes()
    await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
    delete (document as { hidden?: boolean }).hidden
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(store.resultsReveal.revealing).toBe(true))
    // The page loads the folder again, and the server is slow: the wheel is up, longer than the hold
    const slowLoad = deferred<{ items: unknown[]; lastScannedAt: string }>()
    getSavedUnmatchedFiles.mockReturnValueOnce(slowLoad.promise as never)
    const loading = store.initFromRootFolder(1)
    await vi.waitFor(() => expect(store.resultsReveal.pending).toBe(true))
    await vi.advanceTimersByTimeAsync(returnHoldMs + REVEAL_FADE_MS + 1_000)

    // The same results the change brought: nothing new to say, only the line already playing
    slowLoad.resolve({ items: [unmatchedFile('/srv/1/B.mp3')], lastScannedAt: NEWER_AT })
    await loading
    // Not vi.waitFor: with fake timers it moves the clock while it polls
    await flushPromises()
    expect(store.resultsReveal.pending).toBe(false)

    // The wheel is gone: the line is there, for the whole hold
    expect(store.resultsReveal.revealing).toBe(true)
    await vi.advanceTimersByTimeAsync(returnHoldMs + REVEAL_FADE_MS - 1)
    expect(store.resultsReveal.revealing).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(store.resultsReveal.revealing).toBe(false)
  })
})
