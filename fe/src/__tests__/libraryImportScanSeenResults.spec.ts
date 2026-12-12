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
import { useRootFoldersStore } from '@/stores/rootFolders'
import { useToast } from '@/services/toastService'
import { RESULTS_FADE_MS } from '@/stores/libraryImportResultsStaging'
import {
  disposeStores,
  newStore,
  nextJobExternalIds,
  resetHarness,
  serverSays,
  completed,
} from './support/libraryImportScanHarness'
import {
  anotherBrowserCompletes,
  hideTab,
  NEWER_AT,
  pageShowingFolder1,
  paths,
  savedResults,
  showTab,
  toastMessages,
} from './support/libraryImportNewerResultsHelpers'

vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock(
  '@/services/signalr',
  async () => (await import('./support/libraryImportScanHarness')).signalRModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

describe('the results of a scan another browser ran on the folder shown', () => {
  beforeEach(() => {
    resetHarness()
    useToast().toasts.splice(0)
    // The page clock: the fade and its wait are driven by the test
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    // jsdom's own: visible
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  describe('coming back to results that changed meanwhile', () => {
    // What the user sees when he sees the changed results again: loading, fade, rows, one toast
    async function expectPlayedOnce(store: Awaited<ReturnType<typeof newStore>>) {
      await vi.waitFor(() => expect(store.refreshingResults).toBe(true))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await vi.waitFor(() =>
        expect(toastMessages()).toEqual(['Newer scan results received for Folder 1']),
      )
      expect(store.refreshingResults).toBe(false)
      expect(paths(store)).toEqual(['/srv/1/B.mp3'])
      // Seen now: seeing them again says nothing more
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)
      await flushPromises()
      expect(toastMessages()).toHaveLength(1)
    }

    it('plays the change once when a hidden tab is seen again', async () => {
      const store = await pageShowingFolder1()
      hideTab()
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(toastMessages()).toEqual([])

      showTab()

      await expectPlayedOnce(store)
    })

    it('plays it when the user returns to Library Import after a scan landed elsewhere', async () => {
      const store = await pageShowingFolder1()
      store.setPageShown(false)
      anotherBrowserCompletes()
      await vi.waitFor(() => expect(paths(store)).toEqual(['/srv/1/B.mp3']))
      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])

      store.setPageShown(true)

      await expectPlayedOnce(store)
    })

    it('says nothing when the results are the ones last seen', async () => {
      const store = await pageShowingFolder1()
      store.setPageShown(false)
      await flushPromises()

      store.setPageShown(true)
      await flushPromises()

      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
    })

    it('says nothing the first time a folder is seen in a tab', async () => {
      savedResults('/srv/1/B.mp3', NEWER_AT)
      const store = await newStore()
      useRootFoldersStore().folders = [{ id: 1, name: 'Folder 1', path: '/srv/1' }] as never
      store.setPageShown(true)

      await store.initFromRootFolder(1)
      await flushPromises()

      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
      expect(JSON.parse(sessionStorage.getItem('listenarr.libraryImport.seenResults.v2')!)).toEqual(
        {
          '1': { kind: 'rows', scanId: null, at: Date.parse(NEWER_AT) },
        },
      )
    })

    it('says nothing for the results of a scan of this browser shown while hidden', async () => {
      const store = await pageShowingFolder1()
      hideTab()
      nextJobExternalIds('own-1')
      serverSays((jobExternalId) => ({
        ...completed(jobExternalId, '/srv/1/C.mp3'),
        completedAt: NEWER_AT,
      }))
      savedResults('/srv/1/C.mp3', NEWER_AT)
      await store.triggerScan(1)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('done'))

      showTab()
      await flushPromises()
      await vi.advanceTimersByTimeAsync(RESULTS_FADE_MS)

      expect(store.refreshingResults).toBe(false)
      expect(toastMessages()).toEqual([])
      expect(paths(store)).toEqual(['/srv/1/C.mp3'])
    })
  })
})
