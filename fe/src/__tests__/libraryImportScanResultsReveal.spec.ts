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
import {
  completed,
  deferred,
  disposeStores,
  getSavedUnmatchedFiles,
  getUnmatchedJobs,
  jobChanges,
  jobStarts,
  saveHistory,
  savedScan,
  nextJobExternalIds,
  reconnect,
  resetHarness,
  running,
  scanEnds,
  scanUnmatchedFiles,
  serverSays,
} from './support/libraryImportScanHarness'
import {
  hideTab,
  listedJob,
  NEWER_AT,
  pageShowingFolder1,
  paths,
  REVEAL_MS,
  revealOff,
  revealOn,
  revealsPlayed,
  savedResults,
  showTab,
  SHOWN_AT,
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

type Store = Awaited<ReturnType<typeof pageShowingFolder1>>

// The results area says what happens to it in one line: over a wheel while it waits, then on a check
// or a warning icon while the new content comes out of the grey. No toast says it too
const reveal = (store: Store) => {
  const { revealing, revealText, revealTone } = store.resultsReveal
  return revealing ? { text: revealText, tone: revealTone } : null
}
const wheel = (store: Store) =>
  store.resultsReveal.pending ? (store.resultsReveal.pendingText ?? '') : null

const elsewhere = (extra: Record<string, unknown> = {}) => {
  getUnmatchedJobs.mockResolvedValue([listedJob(extra)])
  scanEnds('elsewhere-1')
}

describe('the results area reveals what happened to it', () => {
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

  describe('a scan from another browser', () => {
    it.each([
      [
        'found files',
        {},
        { items: 1 },
        'Newer scan results from another browser: 1 unmatched file',
        'success',
      ],
      [
        'found nothing',
        { itemCount: 0 },
        { items: 0 },
        'All files are in your library, says a newer scan from another browser',
        'success',
      ],
      [
        'failed',
        { status: 'Failed', errorReason: 'folder-unavailable' },
        null,
        'A scan from another browser failed: Folder became unavailable',
        'warning',
      ],
      ['was canceled', { status: 'Canceled' }, null, 'Canceled from another browser', 'warning'],
    ])('says %s, with no toast', async (_name, job, saved, line, tone) => {
      const store = await pageShowingFolder1()
      if (saved)
        getSavedUnmatchedFiles.mockResolvedValue({
          items: saved.items ? [{ ...(await oneFile()) }] : [],
          lastScannedAt: NEWER_AT,
        })
      serverSays((jobExternalId) => ({ jobExternalId, status: 'Failed', items: [] }))

      elsewhere(job)

      await vi.waitFor(() => expect(reveal(store)).toEqual({ text: line, tone }))
      expect(toastMessages()).toEqual([])
      await vi.advanceTimersByTimeAsync(REVEAL_MS)
      expect(reveal(store)).toBeNull()
    })

    it('says the results are no longer on the server, as a warning', async () => {
      const store = await pageShowingFolder1()
      // The server restarted: it has nothing for the folder
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })

      reconnect()

      await vi.waitFor(() =>
        expect(reveal(store)).toEqual({
          text: 'Results no longer available: the server no longer has them',
          tone: 'warning',
        }),
      )
      expect(toastMessages()).toEqual([])
    })

    it('shows the wheel with its line while it runs', async () => {
      const store = await pageShowingFolder1()

      elsewhere({ status: 'Processing', completedAt: null })

      await vi.waitFor(() => expect(wheel(store)).toBe('Another browser is scanning Folder 1…'))
      expect(toastMessages()).toEqual([])
      // What was there stays under it, greyed out
      expect(store.resultsContent?.kind).toBe('rows')
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    })

    it('goes from the wheel to the reveal, with no second wheel in between', async () => {
      const store = await pageShowingFolder1()
      serverSays(running)
      elsewhere({ status: 'Processing', completedAt: null })
      await vi.waitFor(() => expect(wheel(store)).toBe('Another browser is scanning Folder 1…'))
      const seen: Array<string | null> = [wheel(store)]
      const stop = watchWheel(store, seen)

      serverSays((jobExternalId) => ({
        ...completed(jobExternalId, '/srv/1/B.mp3'),
        completedAt: NEWER_AT,
      }))
      getUnmatchedJobs.mockResolvedValue([listedJob()])
      savedResults('/srv/1/B.mp3', NEWER_AT)
      scanEnds('elsewhere-1')
      await vi.waitFor(() => expect(reveal(store)).not.toBeNull())
      stop()

      expect(wheel(store)).toBeNull()
      // Every wheel on the way carried the line of the scan that ran
      expect(new Set(seen.filter((line) => line !== null))).toEqual(
        new Set(['Another browser is scanning Folder 1…']),
      )
    })

    it('reveals what happened while the tab was hidden when it is seen again', async () => {
      const store = await pageShowingFolder1()
      hideTab()

      elsewhere({ status: 'Failed', errorReason: 'folder-unavailable' })
      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('failed'))
      expect(reveal(store)).toBeNull()

      showTab()

      await vi.waitFor(() =>
        expect(reveal(store)).toEqual({
          text: 'A scan from another browser failed: Folder became unavailable',
          tone: 'warning',
        }),
      )
      expect(toastMessages()).toEqual([])
    })
  })

  describe('a scan of this browser', () => {
    async function ownScan(store: Store) {
      nextJobExternalIds('own-1')
      serverSays(running)
      await store.triggerScan(1)
      await vi.waitFor(() => expect(store.scanTask?.status).toBe('running'))
    }

    it('shows the wheel with its line while it runs, over what was there', async () => {
      const store = await pageShowingFolder1()

      await ownScan(store)

      expect(wheel(store)).toBe('Scanning Folder 1…')
      expect(store.resultsContent?.kind).toBe('rows')
    })

    it('reveals the files it found, with no toast', async () => {
      const store = await pageShowingFolder1()
      await ownScan(store)
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: NEWER_AT })
      serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/B.mp3', '/srv/1/C.mp3'))

      scanEnds('own-1')

      await vi.waitFor(() =>
        expect(reveal(store)).toEqual({ text: 'Found 2 unmatched files', tone: 'success' }),
      )
      expect(wheel(store)).toBeNull()
      expect(toastMessages()).toEqual([])
    })

    it('reveals that it found nothing', async () => {
      const store = await pageShowingFolder1()
      await ownScan(store)
      serverSays((jobExternalId) => completed(jobExternalId))

      scanEnds('own-1')

      await vi.waitFor(() =>
        expect(reveal(store)).toEqual({ text: 'All files are in your library', tone: 'success' }),
      )
      expect(toastMessages()).toEqual([])
    })

    it('reveals that it failed, and why', async () => {
      const store = await pageShowingFolder1()
      await ownScan(store)
      serverSays((jobExternalId) => ({
        jobExternalId,
        status: 'Failed',
        errorReason: 'folder-unavailable',
        items: [],
      }))

      scanEnds('own-1')

      await vi.waitFor(() =>
        expect(reveal(store)).toEqual({
          text: 'Scan failed: Folder became unavailable',
          tone: 'warning',
        }),
      )
    })

    it('reveals that it was canceled', async () => {
      const store = await pageShowingFolder1()
      await ownScan(store)

      await store.cancelScan()

      await vi.waitFor(() =>
        expect(reveal(store)).toEqual({ text: 'Scan canceled', tone: 'warning' }),
      )
      expect(toastMessages()).toEqual([])
    })

    it('shows the wheel of a scan it joined, saying whose scan it follows', async () => {
      const store = await pageShowingFolder1()
      scanUnmatchedFiles.mockResolvedValueOnce({
        jobExternalId: 'other-job',
        outcome: 'joined',
        blockedBy: { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:30:00Z' },
      })

      await store.triggerScan(1)

      expect(wheel(store)).toBe('Following the scan another browser started on Folder 1…')
      expect(toastMessages()).toEqual([])
    })
  })

  // The server replaces the folder's previous scan when a scan of it starts: what the area showed
  // stays under the wheel, whatever the scans say meanwhile
  describe('the content under the wheel', () => {
    const previous = () =>
      savedScan({
        jobExternalId: 'job-old',
        status: 'done',
        finishedAt: SHOWN_AT,
        itemCount: 1,
        expiresAt: null,
      })
    const started = () => jobStarts('elsewhere-1', 'Processing')
    const replaced = () => jobChanges('job-old', 'Replaced', 'elsewhere-1')
    // The server dropped the folder's saved results when the new scan started
    const serverReplacedResults = () =>
      getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })
    const orders: Array<[string, Array<() => void>]> = [
      ['started, then the previous scan replaced', [started, replaced]],
      ['the previous scan replaced, then started', [replaced, started]],
    ]

    it.each(orders)('stays the rows shown: %s', async (_name, events) => {
      saveHistory([previous()])
      const store = await pageShowingFolder1()
      expect(store.resultsContent?.kind).toBe('rows')

      serverReplacedResults()
      for (const event of events) event()
      reconnect()

      await vi.waitFor(() => expect(wheel(store)).toBe('Another browser is scanning Folder 1…'))
      await vi.waitFor(() =>
        expect(store.scanHistory.some((s) => s.status === 'replaced')).toBe(true),
      )
      expect(store.resultsContent?.kind).toBe('rows')
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    })

    it.each(orders)('stays "All files are in your library": %s', async (_name, events) => {
      saveHistory([{ ...previous(), itemCount: 0 }])
      const store = await pageShowingFolder1({ saved: 'nothing found' })
      expect(store.resultsContent?.kind).toBe('empty')

      serverReplacedResults()
      for (const event of events) event()
      reconnect()

      await vi.waitFor(() => expect(wheel(store)).toBe('Another browser is scanning Folder 1…'))
      await vi.waitFor(() =>
        expect(store.scanHistory.some((s) => s.status === 'replaced')).toBe(true),
      )
      expect(store.resultsContent?.kind).toBe('empty')
    })

    it('stays what was shown when this browser starts the scan', async () => {
      saveHistory([previous()])
      const store = await pageShowingFolder1()
      nextJobExternalIds('own-1')
      serverSays(running)
      await store.triggerScan(1)

      serverReplacedResults()
      replaced()
      reconnect()

      await vi.waitFor(() =>
        expect(store.scanHistory.some((s) => s.status === 'replaced')).toBe(true),
      )
      await flushPromises()
      expect(wheel(store)).toBe('Scanning Folder 1…')
      expect(store.resultsContent?.kind).toBe('rows')
    })

    it('stays what was shown when the scan started while the tab was hidden', async () => {
      saveHistory([previous()])
      const store = await pageShowingFolder1()
      hideTab()

      serverReplacedResults()
      started()
      replaced()
      await vi.waitFor(() =>
        expect(store.scanHistory.some((s) => s.status === 'replaced')).toBe(true),
      )
      showTab()
      reconnect()
      await flushPromises()

      expect(wheel(store)).toBe('Another browser is scanning Folder 1…')
      expect(store.resultsContent?.kind).toBe('rows')
      expect(paths(store)).toEqual(['/srv/1/A.mp3'])
    })
  })

  describe('how long it lasts', () => {
    it('shows no line when the reveal lasts no time', async () => {
      const store = await pageShowingFolder1()
      revealOff()
      const reveals = revealsPlayed(store)

      elsewhere({ status: 'Failed' })

      await vi.waitFor(() => expect(store.resultsArea?.kind).toBe('failed'))
      await flushPromises()
      expect(reveals).toEqual([])
    })

    // The list says a scan finished after the rows shown, but the server's results are those rows
    it('says nothing when the results loaded are the ones already shown', async () => {
      const store = await pageShowingFolder1()
      const reveals = revealsPlayed(store)
      getUnmatchedJobs.mockResolvedValue([listedJob()])
      savedResults('/srv/1/A.mp3', SHOWN_AT)
      getSavedUnmatchedFiles.mockClear()

      scanEnds('elsewhere-1')

      await vi.waitFor(() => expect(getSavedUnmatchedFiles).toHaveBeenCalled())
      await flushPromises()
      expect(reveals).toEqual([])
      expect(toastMessages()).toEqual([])
    })

    it('ends when another folder is shown', async () => {
      const store = await pageShowingFolder1()
      elsewhere({ status: 'Failed', errorReason: 'folder-unavailable' })
      await vi.waitFor(() => expect(reveal(store)).not.toBeNull())

      const answer = deferred<{ items: unknown[]; lastScannedAt: string | null }>()
      getSavedUnmatchedFiles.mockReturnValueOnce(answer.promise)
      const switching = store.initFromRootFolder(2)

      await vi.waitFor(() => expect(reveal(store)).toBeNull())
      answer.resolve({ items: [], lastScannedAt: null })
      await switching
    })
  })
})

async function oneFile() {
  const { unmatchedFile } = await import('./support/libraryImportScanHarness')
  return unmatchedFile('/srv/1/B.mp3')
}

// Every state of the wheel, from now on
function watchWheel(store: Store, seen: Array<string | null>) {
  return watch(
    () => wheel(store),
    (line) => seen.push(line),
    { flush: 'sync' },
  )
}
