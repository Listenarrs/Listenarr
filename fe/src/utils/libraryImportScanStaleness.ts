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

// What tells a Library Import scan of the session stale
export interface StalenessOfScan {
  jobExternalId: string
  rootFolderId: number
  resultsGone?: boolean
  // Found stale before: stale is final, whatever happens to the scan that replaced it
  stale?: boolean
}

// The stale scans of the session, given newest first (the current one, then the history): a scan
// replaced by a newer one of its folder, or whose results the server no longer has, or found stale
// before (stale is final: erasing the scan that replaced it brings it back to nothing). The latest
// scan of each folder is current otherwise, whatever its state (running, finished, failed,
// canceled).
export function staleScanIds(sessionScans: readonly StalenessOfScan[]): Set<string> {
  const foldersSeen = new Set<number>()
  const staleIds = new Set<string>()
  for (const sessionScan of sessionScans) {
    const replaced = foldersSeen.has(sessionScan.rootFolderId)
    foldersSeen.add(sessionScan.rootFolderId)
    if (replaced || sessionScan.resultsGone || sessionScan.stale)
      staleIds.add(sessionScan.jobExternalId)
  }
  return staleIds
}
