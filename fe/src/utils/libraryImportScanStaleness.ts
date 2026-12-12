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
import type { ScanTaskStatus } from '@/utils/libraryImportScanTask'

// What tells a Library Import scan of the session stale
export interface StalenessOfScan {
  jobExternalId: string
  rootFolderId: number
  status?: ScanTaskStatus
}

// The server's states that mean the job's results are gone for good
const GONE_STATUSES: readonly ScanTaskStatus[] = ['replaced', 'expired', 'invalid']
// An older scan with these ends has no results to lose: a newer scan of its folder supersedes it
const SUPERSEDABLE_STATUSES: readonly ScanTaskStatus[] = ['failed', 'canceled']

// The stale scans of the session, given newest first (the current one, then the history): the ones
// the server says are gone (replaced, expired, unknown), and the older failed or canceled scans of a
// folder that has a newer scan. An older done scan stays current until the server says otherwise: it
// replaces it when the newer scan starts, so the page infers nothing from the newer scan's fate.
export function staleScanIds(sessionScans: readonly StalenessOfScan[]): Set<string> {
  const foldersSeen = new Set<number>()
  const staleIds = new Set<string>()
  for (const sessionScan of sessionScans) {
    const superseded =
      foldersSeen.has(sessionScan.rootFolderId) &&
      !!sessionScan.status &&
      SUPERSEDABLE_STATUSES.includes(sessionScan.status)
    foldersSeen.add(sessionScan.rootFolderId)
    const gone = !!sessionScan.status && GONE_STATUSES.includes(sessionScan.status)
    if (superseded || gone) staleIds.add(sessionScan.jobExternalId)
  }
  return staleIds
}

// Whether a scan can be erased (Clear stale, Dismiss, the trim of the history): not while the server
// has not answered its cancel, which erasing would never send again
export function clearableScan(sessionScan: StalenessOfScan | undefined): boolean {
  return sessionScan?.status !== 'canceling'
}
