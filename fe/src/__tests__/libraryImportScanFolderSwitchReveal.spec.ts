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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActivePinia } from 'pinia'
import { watch } from 'vue'
import { useToast } from '@/services/toastService'
import { useRootFoldersStore } from '@/stores/rootFolders'
import {
  deferred,
  disposeStores,
  getSavedUnmatchedFiles,
  getUnmatchedJobs,
  httpError,
  newStore,
  resetHarness,
  serverSays,
  scanEnds,
  unmatchedFile,
} from './support/libraryImportScanHarness'
import {
  listedJob,
  pageShowingFolder1,
  REVEAL_MS,
  revealOff,
  revealOn,
  revealsPlayed,
  SHOWN_AT,
  toastMessages,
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

type Store = Awaited<ReturnType<typeof pageShowingFolder1>>

// The results area says what happens to it in one line: over a wheel while it waits, then on a check
// or a warning icon while the new content comes out of the grey. No toast says it too
const reveal = (store: Store) => {
  const { revealing, revealText, revealTone } = store.resultsReveal
  return revealing ? { text: revealText, tone: revealTone } : null
}
const wheel = (store: Store) =>
  store.resultsReveal.pending ? (store.resultsReveal.pendingText ?? '') : null

describe('the results area, when another folder is shown', () => {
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

  // Switching folders: the wheel says the folder loads, the area never shows a state that is not the
  // folder's own, then the reveal says what the folder holds (or what changed since it was last seen)
  describe('switching to another folder', () => {
    type Saved = { items: unknown[]; lastScannedAt: string | null }
    const folder2Rows = { items: [{ ...oneFileSync('/srv/2/X.mp3') }], lastScannedAt: SHOWN_AT }

    // Every state the area showed from now on, to catch one that is not the folder's own
    function watchStates(store: Store) {
      const states: string[] = []
      watch(
        () =>
          `${store.resultsContent?.kind ?? 'room'}${store.resultsReveal.pending ? '+wheel' : ''}`,
        (state) => states.push(state),
        { flush: 'sync' },
      )
      return states
    }

    // The folder shown before: "All files are in your library" (the case that flashed), or rows
    async function onFolder2(saved: Saved, from: 'nothing found' | 'a file' = 'nothing found') {
      const store = await pageShowingFolder1({ saved: from })
      const answer = deferred<Saved>()
      getSavedUnmatchedFiles.mockReturnValueOnce(answer.promise)
      const loading = store.initFromRootFolder(2)
      return { store, answer, loading, saved }
    }

    it('shows the wheel over an empty room while the folder loads, never "No scan results yet"', async () => {
      const { store, answer, loading, saved } = await onFolder2(folder2Rows)
      const states = watchStates(store)

      expect(wheel(store)).toBe('Loading Folder 2…')
      expect(store.resultsContent).toBeNull()
      answer.resolve(saved)
      await loading
      await flushPromises()

      expect(wheel(store)).toBeNull()
      expect(store.resultsContent?.kind).toBe('rows')
      expect(states).not.toContain('none')
      expect(states).not.toContain('none+wheel')
    })

    it.each([
      ['rows', folder2Rows, '1 unmatched file', 'success'],
      [
        'nothing found',
        { items: [], lastScannedAt: SHOWN_AT },
        'All files are in your library',
        'success',
      ],
      ['never scanned', { items: [], lastScannedAt: null }, 'No scan results yet', 'success'],
    ])('reveals what the folder holds once it loaded: %s', async (_name, saved, text, tone) => {
      const { store, answer, loading } = await onFolder2(saved)

      answer.resolve(saved)
      await loading
      await flushPromises()

      expect(reveal(store)).toEqual({ text, tone })
      expect(toastMessages()).toEqual([])
      await vi.advanceTimersByTimeAsync(REVEAL_MS)
      expect(reveal(store)).toBeNull()
    })

    it('reveals what a folder seen before holds when nothing changed since', async () => {
      const store = await pageShowingFolder1()
      await store.initFromRootFolder(2)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      await store.initFromRootFolder(1)
      await flushPromises()

      expect(reveal(store)).toEqual({ text: '1 unmatched file', tone: 'success' })
      expect(toastMessages()).toEqual([])
    })

    it('plays one reveal, carrying the cause, when the folder changed since it was last seen', async () => {
      const store = await pageShowingFolder1()
      await store.initFromRootFolder(2)
      await flushPromises()
      await store.initFromRootFolder(1)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(REVEAL_MS)
      getUnmatchedJobs.mockResolvedValue([
        listedJob({
          rootFolderPath: '/srv/2',
          status: 'Failed',
          errorReason: 'folder-unavailable',
        }),
      ])
      serverSays((jobExternalId) => ({
        jobExternalId,
        status: 'Failed',
        errorReason: 'folder-unavailable',
        items: [],
      }))
      scanEnds('elsewhere-1')
      await vi.waitFor(() => expect(store.scanHistory).toHaveLength(1))
      const reveals = revealsPlayed(store)

      await store.initFromRootFolder(2)
      await flushPromises()
      await vi.advanceTimersByTimeAsync(REVEAL_MS)

      expect(reveals).toEqual(['A scan from another browser failed: Folder became unavailable'])
      expect(toastMessages()).toEqual([])
    })

    it('shows the wheel when the page opens on a folder, with no reveal line', async () => {
      const store = await newStore()
      useRootFoldersStore().folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
      store.setPageShown(true)
      const answer = deferred<Saved>()
      getSavedUnmatchedFiles.mockReturnValueOnce(answer.promise)
      const reveals = revealsPlayed(store)

      const opening = store.initFromRootFolder(1)
      expect(wheel(store)).toBe('Loading Folder 1…')
      answer.resolve({ items: [], lastScannedAt: null })
      await opening
      await flushPromises()

      expect(wheel(store)).toBeNull()
      expect(reveals).toEqual([])
    })

    // The folder was removed meanwhile: the server has nothing to say of it
    it('ends the wheel and shows no results when the folder’s saved results cannot be loaded', async () => {
      const store = await pageShowingFolder1({ saved: 'a file' })
      getSavedUnmatchedFiles.mockRejectedValueOnce(httpError(404))

      await store.initFromRootFolder(2)
      await flushPromises()

      expect(wheel(store)).toBeNull()
      expect(store.resultsArea).toMatchObject({ kind: 'none' })
      expect(store.resultsContent).toMatchObject({ kind: 'none' })
    })
  })
})

function oneFileSync(fullPath: string) {
  return unmatchedFile(fullPath)
}
