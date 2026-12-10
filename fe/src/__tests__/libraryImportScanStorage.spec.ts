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
  loadRunningScanConflict,
  loadScanHistory,
  loadScanTask,
  onScanStateChanged,
  RUNNING_SCAN_CONFLICT_STORAGE_KEY,
  saveRunningScanConflict,
  saveScanHistory,
  saveScanTask,
  SCAN_HISTORY_STORAGE_KEY,
  SCAN_STATE_LOCK,
  SCAN_TASK_STORAGE_KEY,
  withScanStateLock,
} from '@/utils/libraryImportScanStorage'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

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

  // Every tab of the browser reads what one of them saved, and it survives a restart
  it('keeps the scans in localStorage, shared by every tab', () => {
    saveScanTask(scan('current', { status: 'running', finishedAt: null }))
    saveScanHistory([scan('earlier')])
    saveRunningScanConflict({
      jobExternalId: 'other',
      rootFolderId: 1,
      status: 'Processing',
      enqueuedAt: '2026-10-21T10:30:00Z',
    })

    expect(sessionStorage.length).toBe(0)
    expect(loadScanTask()).toMatchObject({ jobExternalId: 'current', status: 'running' })
    expect(loadScanHistory().map((saved) => saved.jobExternalId)).toEqual(['earlier'])
    expect(loadRunningScanConflict()).toMatchObject({ jobExternalId: 'other', rootFolderId: 1 })

    saveScanTask(null)
    saveRunningScanConflict(null)
    expect(localStorage.getItem(SCAN_TASK_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(RUNNING_SCAN_CONFLICT_STORAGE_KEY)).toBeNull()
  })

  // A hand edit or another version: what can't be followed is dropped, not the whole history
  it('drops what it cannot read', () => {
    localStorage.setItem(SCAN_TASK_STORAGE_KEY, '7')
    localStorage.setItem(
      SCAN_HISTORY_STORAGE_KEY,
      JSON.stringify([scan('kept'), { jobExternalId: 'no-folder' }, scan('', {})]),
    )
    localStorage.setItem(RUNNING_SCAN_CONFLICT_STORAGE_KEY, '{"jobExternalId":3}')

    expect(loadScanTask()).toBeNull()
    expect(loadScanHistory().map((saved) => saved.jobExternalId)).toEqual(['kept'])
    expect(loadRunningScanConflict()).toBeNull()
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
