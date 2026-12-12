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
import {
  loadErasedScanIds,
  loadScanHistory,
  loadScanTask,
  onScanStateChanged,
  rememberErasedScans,
  saveScanHistory,
  saveScanTask,
  SCAN_HISTORY_STORAGE_KEY,
  SCAN_STATE_LOCK,
  SCAN_TASK_STORAGE_KEY,
  withScanStateLock,
} from '@/utils/libraryImportScanStorage'
import type { LibraryImportScanTask } from '@/stores/libraryImport'
import { ERASED_SCAN_IDS_KEPT } from '@/utils/libraryImportScanTask'

const scan = (jobExternalId: string, extra: Partial<LibraryImportScanTask> = {}) =>
  ({
    jobExternalId,
    rootFolderId: 1,
    folderName: 'Folder 1',
    status: 'done',
    startedAt: '2026-10-21T10:40:00Z',
    finishedAt: '2026-10-21T10:42:00Z',
    error: null,
    itemCount: 2,
    ...extra,
  }) as LibraryImportScanTask

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

describe('libraryImportScanStorage', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the marks of a job another browser started, and drops a scan with a wrong one', () => {
    saveScanHistory([
      scan('elsewhere', { startedElsewhere: true, foundAtOpenActive: false }),
      scan('hand-edited', { startedElsewhere: 'yes' as never }),
      scan('also-edited', { foundAtOpenActive: 1 as never }),
    ])

    expect(loadScanHistory().map((kept) => kept.jobExternalId)).toEqual(['elsewhere'])
  })

  it('remembers the scans erased, the oldest forgotten first', () => {
    rememberErasedScans(['a', 'b'])
    rememberErasedScans(Array.from({ length: ERASED_SCAN_IDS_KEPT }, (_, index) => `n${index}`))

    const erased = loadErasedScanIds()
    expect(erased).toHaveLength(ERASED_SCAN_IDS_KEPT)
    expect(erased).not.toContain('a')
    expect(erased.at(-1)).toBe(`n${ERASED_SCAN_IDS_KEPT - 1}`)
  })

  // Every tab of the browser reads what one of them saved, and it survives a restart
  it('keeps the scans in localStorage, shared by every tab', () => {
    saveScanTask(scan('current', { status: 'running', finishedAt: null }))
    saveScanHistory([scan('earlier')])

    expect(sessionStorage.length).toBe(0)
    expect(loadScanTask()).toMatchObject({ jobExternalId: 'current', status: 'running' })
    expect(loadScanHistory().map((saved) => saved.jobExternalId)).toEqual(['earlier'])

    saveScanTask(null)
    expect(localStorage.getItem(SCAN_TASK_STORAGE_KEY)).toBeNull()
  })

  // A hand edit or another version: what can't be followed is dropped, not the whole history
  it('drops what it cannot read', () => {
    localStorage.setItem(SCAN_TASK_STORAGE_KEY, '7')
    localStorage.setItem(
      SCAN_HISTORY_STORAGE_KEY,
      JSON.stringify([scan('kept'), { jobExternalId: 'no-folder' }, scan('', {})]),
    )

    expect(loadScanTask()).toBeNull()
    expect(loadScanHistory().map((saved) => saved.jobExternalId)).toEqual(['kept'])
  })

  // The model changed (statuses and fields): what an earlier version saved lives under other keys,
  // which this one never reads, so it cannot be mistaken for a scan of the new model
  it('ignores the scans an earlier version saved under its own keys', () => {
    localStorage.setItem('listenarr.libraryImport.scanTask', JSON.stringify(scan('old-current')))
    localStorage.setItem('listenarr.libraryImport.scanHistory', JSON.stringify([scan('old-past')]))

    expect(loadScanTask()).toBeNull()
    expect(loadScanHistory()).toEqual([])
    expect(SCAN_TASK_STORAGE_KEY).toMatch(/\.v2$/)
    expect(SCAN_HISTORY_STORAGE_KEY).toMatch(/\.v2$/)
  })

  it.each([
    'starting',
    'queued',
    'running',
    'canceling',
    'done',
    'failed',
    'canceled',
    'replaced',
    'expired',
    'invalid',
  ] as const)('reads a saved scan that is %s', (status) => {
    saveScanTask(scan('saved', { status }))

    expect(loadScanTask()).toMatchObject({ jobExternalId: 'saved', status })
  })

  it('keeps what a scan waiting for another job saved', () => {
    const waiting = scan('saved', {
      status: 'queued',
      ownJobExternalId: 'own',
      startTries: 2,
      expiresAt: '2026-10-21T11:42:00Z',
      replacedBy: 'newer',
      waitingForUser: {
        reason: 'joined',
        blockedBy: { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:30:00Z' },
      },
      resolvedAutomatically: 'started-after-wait',
    })
    saveScanTask(waiting)

    expect(loadScanTask()).toEqual(waiting)
  })

  // A hand edit or a bug: a scan that cannot be followed, or whose retry count would loop, is dropped
  it.each([
    ['an unknown status', { status: 'paused' }],
    ['a folder that is not a number', { rootFolderId: '1' }],
    ['a negative start count', { status: 'starting', startTries: -1 }],
    ['a start count that is not a whole number', { status: 'starting', startTries: 1.5 }],
    ['an own job id that is not text', { ownJobExternalId: 7 }],
    ['an expiry that is not text', { expiresAt: 7 }],
    [
      'a waiting reason it does not know',
      {
        waitingForUser: {
          reason: 'bored',
          blockedBy: { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:30:00Z' },
        },
      },
    ],
    [
      'a waiting scan whose blocking folder is not text',
      {
        waitingForUser: {
          reason: 'queued',
          blockedBy: { rootFolderPath: 7, startedAt: '2026-10-21T10:30:00Z' },
        },
      },
    ],
    [
      'a waiting scan whose blocking job has no start time',
      { waitingForUser: { reason: 'queued', blockedBy: { rootFolderPath: '/srv/1' } } },
    ],
    ['an automatic resolution it does not know', { resolvedAutomatically: 'by-magic' }],
  ])('drops a saved scan with %s', (_, broken) => {
    localStorage.setItem(
      SCAN_HISTORY_STORAGE_KEY,
      JSON.stringify([scan('kept'), scan('broken', broken as Partial<LibraryImportScanTask>)]),
    )

    expect(loadScanHistory().map((saved) => saved.jobExternalId)).toEqual(['kept'])
  })

  // A hand edit, or two saves racing in an older version: one scan per job, the newest kept
  it('keeps one scan per job external id', () => {
    localStorage.setItem(
      SCAN_HISTORY_STORAGE_KEY,
      JSON.stringify([scan('twice', { itemCount: 5 }), scan('once'), scan('twice')]),
    )

    expect(loadScanHistory().map((saved) => [saved.jobExternalId, saved.itemCount])).toEqual([
      ['twice', 5],
      ['once', 2],
    ])
  })

  // Without Web Locks: one change at a time within the tab, the first run at once
  it('runs one change at a time without Web Locks, starting at once when free', async () => {
    vi.stubGlobal('navigator', {})
    const order: string[] = []
    const firstHeld = deferred()

    const first = withScanStateLock(async () => {
      order.push('first starts')
      await firstHeld.promise
      order.push('first ends')
    })
    const second = withScanStateLock(() => {
      order.push('second')
    })
    expect(order).toEqual(['first starts'])

    firstHeld.resolve()
    await Promise.all([first, second])
    expect(order).toEqual(['first starts', 'first ends', 'second'])
  })

  // A change that fails does not hold the next ones forever
  it('goes on after a change that failed', async () => {
    vi.stubGlobal('navigator', {})

    await expect(
      withScanStateLock(() => {
        throw new Error('broken')
      }),
    ).rejects.toThrow('broken')
    await expect(withScanStateLock(() => 'next')).resolves.toBe('next')
  })

  // With Web Locks, the browser's lock is shared by every tab: changes are taken under it
  it('takes the browser-wide lock when the browser has one', async () => {
    const request = vi.fn((name: string, work: () => unknown) => Promise.resolve(work()))
    vi.stubGlobal('navigator', { locks: { request } })

    await expect(withScanStateLock(() => 'done')).resolves.toBe('done')

    expect(request).toHaveBeenCalledWith(SCAN_STATE_LOCK, expect.any(Function))
  })

  // Another tab saved the scans: the listener hears of it, not of other keys
  it('tells when another tab changed the scans, and only then', () => {
    const listener = vi.fn()
    const stop = onScanStateChanged(listener)

    window.dispatchEvent(new StorageEvent('storage', { key: SCAN_HISTORY_STORAGE_KEY }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'listenarr.other' }))
    // localStorage cleared in another tab: the scans went too
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    stop()
    window.dispatchEvent(new StorageEvent('storage', { key: SCAN_TASK_STORAGE_KEY }))

    expect(listener).toHaveBeenCalledTimes(2)
  })
})
