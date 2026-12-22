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
import { SCAN_HISTORY_SHOWN } from '@/utils/libraryImportScanTask'
import type { ScanJob } from '@/stores/libraryImportScanJobs'

// The scans this tab saw end, kept in the tab's session storage: after a reload they are still in its
// history, though the server may no longer hold them
export const SEEN_ENDED_STORAGE_KEY = 'listenarr.libraryImport.seenEndedScans'

// The statuses of a scan that ended: a scan still queued or running is the server's to say
const ENDED_STATUSES: readonly string[] = ['done', 'failed', 'canceled', 'replaced', 'expired']

// What the storage holds is anyone's to write (another version of the page, the user): an entry is kept
// only when it has what the history reads, and its lists are lists
function isSavedScan(saved: unknown): saved is ScanJob {
  const entry = saved as Partial<Record<keyof ScanJob, unknown>> | null
  return (
    typeof entry === 'object' &&
    entry !== null &&
    typeof entry.jobExternalId === 'string' &&
    entry.jobExternalId !== '' &&
    typeof entry.rootFolderId === 'number' &&
    typeof entry.rootFolderPath === 'string' &&
    typeof entry.status === 'string' &&
    ENDED_STATUSES.includes(entry.status) &&
    typeof entry.startedAt === 'string' &&
    !Number.isNaN(Date.parse(entry.startedAt))
  )
}

export function readSeenEndedScans(storage: Storage): ScanJob[] {
  try {
    const saved = JSON.parse(storage.getItem(SEEN_ENDED_STORAGE_KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved
      .filter(isSavedScan)
      .map((scan) => (Array.isArray(scan.joinedBy) ? scan : { ...scan, joinedBy: [] }))
  } catch {
    return []
  }
}

// The user signed out: what this tab saw of their scans is not for the next one
export function forgetSeenEndedScans(storage: Storage) {
  try {
    storage.removeItem(SEEN_ENDED_STORAGE_KEY)
  } catch {
    /* non-fatal: the storage is unreachable, there is nothing more to forget */
  }
}

// Newest started first, the ten the history shows
export function rememberSeenEndedScan(storage: Storage, job: ScanJob) {
  const kept = [
    job,
    ...readSeenEndedScans(storage).filter((seen) => seen.jobExternalId !== job.jobExternalId),
  ]
    .sort((left, right) => Date.parse(right.startedAt) - Date.parse(left.startedAt))
    .slice(0, SCAN_HISTORY_SHOWN)
  try {
    storage.setItem(SEEN_ENDED_STORAGE_KEY, JSON.stringify(kept))
  } catch {
    /* non-fatal: the history just does not survive a reload */
  }
}
