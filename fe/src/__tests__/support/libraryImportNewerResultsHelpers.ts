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
// What the specs of a scan another browser ran on the folder shown share: a page showing folder 1,
// the server's list and the page clock helpers. A spec mocks the modules (see the harness)
import { flushPromises } from '@vue/test-utils'
import { watch } from 'vue'
import { expect, vi } from 'vitest'
import { useToast } from '@/services/toastService'
import { resultsReveal } from '@/utils/resultsReveal'
import {
  advancedSearch,
  completed,
  deferred,
  getSavedUnmatchedFiles,
  getUnmatchedJobs,
  newStore,
  reconnect,
  running,
  scanEnds,
  serverSays,
  unmatchedFile,
  canceledEvent,
  completedEvent,
  failedEvent,
  otherBrowser,
  queuedEvent,
  runningEvent,
  serverPushes,
} from './libraryImportScanHarness'

// The reveal of the results area plays in these specs, on the page clock: the line is readable for
// the hold, then fades (the setup sets both to 0, which turns the reveal off)
export const REVEAL_HOLD_MS = 300
export const REVEAL_FADE_MS = 200
export const REVEAL_MS = REVEAL_HOLD_MS + REVEAL_FADE_MS
export function revealOn() {
  resultsReveal.holdMs = REVEAL_HOLD_MS
  resultsReveal.fadeMs = REVEAL_FADE_MS
}
export function revealOff() {
  resultsReveal.holdMs = 0
  resultsReveal.fadeMs = 0
}

export const SHOWN_AT = '2026-10-21T10:00:00Z'
export const NEWER_AT = '2026-10-21T10:05:00Z'

// A job another browser ran on folder 1, finished after the rows the page shows
export function listedJob(extra: Record<string, unknown> = {}) {
  return {
    jobExternalId: 'elsewhere-1',
    rootFolderPath: '/srv/1',
    status: 'Completed',
    enqueuedAt: '2026-10-21T10:01:00Z',
    completedAt: NEWER_AT,
    expiresAt: '2099-01-01T00:00:00Z',
    itemCount: 1,
    ...extra,
  }
}

// The server tells the event of a job another browser ran, as the job is listed (its status says which)
export function pushListedJob(job: ReturnType<typeof listedJob>) {
  const origin = { origin: otherBrowser }
  const start = { rootFolderPath: job.rootFolderPath, startedAt: job.enqueuedAt }
  const id = job.jobExternalId
  if (job.status === 'Failed')
    serverPushes(
      failedEvent(
        id,
        {
          error: null,
          errorReason: (job as { errorReason?: string }).errorReason ?? null,
          ...start,
        },
        origin,
      ),
    )
  else if (job.status === 'Canceled')
    serverPushes(
      canceledEvent(id, { ...origin, triggeredBy: otherBrowser, lastChangeBy: otherBrowser }),
    )
  else if (job.status === 'Queued') serverPushes(queuedEvent(id, start, origin))
  else if (job.status === 'Processing') serverPushes(runningEvent(id, start, origin))
  else serverPushes(completedEvent(id, job.itemCount as number, start, origin))
}

export const savedResults = (fullPath: string, lastScannedAt: string) =>
  getSavedUnmatchedFiles.mockResolvedValue({ items: [unmatchedFile(fullPath)], lastScannedAt })

// The page shows folder 1, and the server holds no other job yet. Its saved results: one file scanned
// at SHOWN_AT; a scan at SHOWN_AT that found nothing; or none, the folder was never scanned
// beforeCheck: called with the store once the folder is shown, before the page asks the server
// about the scans (to watch what the check brings)
export async function pageShowingFolder1({
  saved = 'a file',
  beforeCheck,
}: { saved?: string; beforeCheck?: (store: Awaited<ReturnType<typeof newStore>>) => void } = {}) {
  if (saved === 'nothing found')
    getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: SHOWN_AT })
  else if (saved === 'never scanned')
    getSavedUnmatchedFiles.mockResolvedValue({ items: [], lastScannedAt: null })
  else savedResults('/srv/1/A.mp3', SHOWN_AT)
  const store = await newStore()
  store.setPageShown(true)
  await store.initFromRootFolder(1)
  beforeCheck?.(store)
  // The scans the server holds, fetched as the tab does when it opens
  await reconnect()
  await flushPromises()
  getUnmatchedJobs.mockClear()
  return store
}

// Another browser's scan of folder 1 completes: the page hears the end, and the list says what it is
export function anotherBrowserCompletes() {
  getUnmatchedJobs.mockResolvedValue([listedJob()])
  savedResults('/srv/1/B.mp3', NEWER_AT)
  pushListedJob(listedJob())
}

// Start Matching on the rows shown, held until the test lets its search end
export async function matchingHeld(store: Awaited<ReturnType<typeof newStore>>) {
  const search = deferred<never[]>()
  advancedSearch.mockReturnValueOnce(search.promise)
  store.startProcessing()
  await vi.waitFor(() => expect(advancedSearch).toHaveBeenCalledTimes(1))
  return search
}

// The tab nobody sees: the document is hidden
export function hideTab() {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
}

// What the user who sees the page gets: the new rows come out of the grey with a line saying
// where they come from, and no toast
export async function expectRevealThenNewRows(store: Awaited<ReturnType<typeof newStore>>) {
  await vi.waitFor(() => expect(store.resultsReveal.revealing).toBe(true))
  expect(paths(store)).toEqual(['/srv/1/B.mp3'])
  expect(store.resultsReveal.revealText).toBe(
    'Newer scan results from another browser: 1 unmatched file',
  )
  expect(store.resultsReveal.revealTone).toBe('success')
  expect(toastMessages()).toEqual([])
  await vi.advanceTimersByTimeAsync(REVEAL_MS)
  expect(store.resultsReveal.revealing).toBe(false)
}

// The reveals played from now on: the line of each, in order
export function revealsPlayed(store: Awaited<ReturnType<typeof newStore>>) {
  const lines: Array<string | null> = []
  watch(
    () => store.resultsReveal.revealing,
    (revealing) => {
      if (revealing) lines.push(store.resultsReveal.revealText)
    },
    { flush: 'sync' },
  )
  return lines
}

// Another browser's scan of folder 1 that this page followed while it ran, ending now
export async function followedScanCompletes(store: Awaited<ReturnType<typeof newStore>>) {
  serverSays(running)
  getUnmatchedJobs.mockResolvedValue([listedJob({ status: 'Processing', completedAt: null })])
  await reconnect()
  await vi.waitFor(() => expect(store.scanHistory[0]?.status).toBe('running'))
  serverSays((jobExternalId) => completed(jobExternalId, '/srv/1/B.mp3'))
  savedResults('/srv/1/B.mp3', NEWER_AT)
  scanEnds('elsewhere-1')
}

// The tab becomes visible again
export function showTab() {
  delete (document as { hidden?: boolean }).hidden
  document.dispatchEvent(new Event('visibilitychange'))
}

export const paths = (store: Awaited<ReturnType<typeof newStore>>) =>
  store.itemList.map((item) => item.fullPath)
export const toastMessages = () => useToast().toasts.map((toast) => toast.message)

// Another browser's scan of folder 1 that runs, as the server says it
export function jobStartsOf(jobExternalId: string) {
  pushListedJob(listedJob({ jobExternalId, status: 'Processing', completedAt: null }))
}
