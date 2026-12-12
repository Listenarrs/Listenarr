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
// Where the Library Import scans live: in localStorage, shared by every tab of the browser and kept
// across restarts. Changes are made one at a time across tabs (withScanStateLock), and every tab
// hears of another one's (onScanStateChanged).
import {
  ERASED_SCAN_IDS_KEPT,
  type LibraryImportScanTask,
  SCAN_RESOLUTIONS,
  SCAN_TASK_STATUSES,
} from '@/utils/libraryImportScanTask'

// The scan model changed (new statuses, no stale flag): its scans live under new keys, so what an
// earlier version saved is never read as one of these
export const SCAN_TASK_STORAGE_KEY = 'listenarr.libraryImport.scanTask.v2'
// The earlier scans, newest first: the Jobs page lists them
export const SCAN_HISTORY_STORAGE_KEY = 'listenarr.libraryImport.scanHistory.v2'
// The scans the user erased (Clear stale, Dismiss, the trim), so the server's job list does not bring
// them back
export const SCAN_ERASED_STORAGE_KEY = 'listenarr.libraryImport.scanErased.v2'
// The browser-wide lock (Web Locks) every change of the scans is made under
export const SCAN_STATE_LOCK = 'listenarr.libraryImport.scans'

const SCAN_STATE_KEYS = new Set([SCAN_TASK_STORAGE_KEY, SCAN_HISTORY_STORAGE_KEY])

const isOptionalBoolean = (value: unknown) => value === undefined || typeof value === 'boolean'
const isOptionalText = (value: unknown) => value === undefined || typeof value === 'string'

// The scan another job holds this one back for, as the server described it
function isWaitingForUser(value: unknown): boolean {
  if (value === undefined) return true
  if (typeof value !== 'object' || value === null) return false
  const waiting = value as { reason?: unknown; blockedBy?: Record<string, unknown> | null }
  return (
    (waiting.reason === 'joined' || waiting.reason === 'queued') &&
    typeof waiting.blockedBy?.rootFolderPath === 'string' &&
    typeof waiting.blockedBy?.startedAt === 'string'
  )
}

// A saved scan a tab can follow: a job external id, a folder, a known status and a readable start
// time, and what else it holds in the shape the page writes. Anything else (a hand edit, another
// version) is dropped, or it would be asked about, or sent again, forever
export function isSavedScan(savedValue: unknown): savedValue is LibraryImportScanTask {
  if (typeof savedValue !== 'object' || savedValue === null) return false
  const savedScan = savedValue as Partial<Record<keyof LibraryImportScanTask, unknown>>
  return (
    typeof savedScan.jobExternalId === 'string' &&
    savedScan.jobExternalId !== '' &&
    typeof savedScan.rootFolderId === 'number' &&
    SCAN_TASK_STATUSES.includes(savedScan.status as LibraryImportScanTask['status']) &&
    typeof savedScan.startedAt === 'string' &&
    Number.isFinite(Date.parse(savedScan.startedAt)) &&
    isOptionalText(savedScan.ownJobExternalId) &&
    isOptionalText(savedScan.replacedBy) &&
    isOptionalBoolean(savedScan.startedElsewhere) &&
    isOptionalBoolean(savedScan.foundAtOpenActive) &&
    (savedScan.expiresAt === undefined ||
      savedScan.expiresAt === null ||
      typeof savedScan.expiresAt === 'string') &&
    (savedScan.startTries === undefined ||
      (Number.isInteger(savedScan.startTries) && (savedScan.startTries as number) >= 0)) &&
    isWaitingForUser(savedScan.waitingForUser) &&
    (savedScan.resolvedAutomatically === undefined ||
      SCAN_RESOLUTIONS.includes(
        savedScan.resolvedAutomatically as (typeof SCAN_RESOLUTIONS)[number],
      ))
  )
}

function readSaved(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function writeSaved(key: string, savedValue: unknown) {
  try {
    if (savedValue === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(savedValue))
  } catch {
    /* non-fatal: storage full or blocked */
  }
}

export function loadScanTask(): LibraryImportScanTask | null {
  const savedScanTask = readSaved(SCAN_TASK_STORAGE_KEY)
  return isSavedScan(savedScanTask) ? savedScanTask : null
}

export function saveScanTask(scanTask: LibraryImportScanTask | null) {
  writeSaved(SCAN_TASK_STORAGE_KEY, scanTask)
}

// Broken entries are dropped, not the whole history; one entry per scan (the first, the newest)
export function loadScanHistory(): LibraryImportScanTask[] {
  const savedHistory = readSaved(SCAN_HISTORY_STORAGE_KEY)
  if (!Array.isArray(savedHistory)) return []
  const seen = new Set<string>()
  return savedHistory.filter(isSavedScan).filter((savedScan) => {
    if (seen.has(savedScan.jobExternalId)) return false
    seen.add(savedScan.jobExternalId)
    return true
  })
}

export function saveScanHistory(scanHistory: LibraryImportScanTask[]) {
  writeSaved(SCAN_HISTORY_STORAGE_KEY, scanHistory)
}

export function loadErasedScanIds(): string[] {
  const savedIds = readSaved(SCAN_ERASED_STORAGE_KEY)
  return Array.isArray(savedIds) ? savedIds.filter((id) => typeof id === 'string') : []
}

// Under the scan lock, with the erasing
export function rememberErasedScans(jobExternalIds: string[]) {
  if (jobExternalIds.length === 0) return
  const kept = [...loadErasedScanIds(), ...jobExternalIds].slice(-ERASED_SCAN_IDS_KEPT)
  writeSaved(SCAN_ERASED_STORAGE_KEY, kept)
}

// Without Web Locks (an older browser, the tests): the changes of this tab, one at a time. Tabs
// could then race: two starts of a folder at once reach the server, which joins the second to the
// first (one scan runs)
let pendingChanges: Promise<unknown> = Promise.resolve()
let changeRunning = false

function withTabLock<T>(change: () => T | Promise<T>): Promise<T> {
  // Free: the change starts at once, so a change made right after a click is already there
  if (!changeRunning) {
    changeRunning = true
    let result: T | Promise<T>
    try {
      result = change()
    } catch (changeError) {
      changeRunning = false
      return Promise.reject(changeError)
    }
    // Done at once: free again at once, so the next change made in the same task runs at once too
    if (!(result instanceof Promise)) {
      changeRunning = false
      return Promise.resolve(result)
    }
    const done = result.finally(() => {
      changeRunning = false
    })
    pendingChanges = done.catch(() => undefined)
    return done
  }
  const queued = pendingChanges.then(() => withTabLock(change))
  pendingChanges = queued.catch(() => undefined)
  return queued
}

type WebLocks = { request<T>(name: string, callback: () => T | Promise<T>): Promise<T> }

// Runs a change of the scans under the browser-wide lock: one tab at a time, each reading the scans
// fresh inside it. Never called from inside itself: the lock is not reentrant
export function withScanStateLock<T>(change: () => T | Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: WebLocks } | undefined)?.locks
  if (locks?.request) return locks.request(SCAN_STATE_LOCK, change)
  return withTabLock(change)
}

// Another tab saved the scans (the storage event fires in every other tab, never in the one that
// wrote); a cleared storage (key null) took them too
export function onScanStateChanged(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const changed = (storageEvent: StorageEvent) => {
    if (storageEvent.key === null || SCAN_STATE_KEYS.has(storageEvent.key)) listener()
  }
  window.addEventListener('storage', changed)
  return () => window.removeEventListener('storage', changed)
}
