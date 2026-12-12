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
import { useToast } from '@/services/toastService'
import type { ScanServerState } from '@/utils/libraryImportScanServerState'
import type { ScanResolvedAutomatically } from '@/utils/libraryImportScanTask'

// How long the toast of a scan settled by itself stays: long enough to read a sentence
export const SETTLED_NOTICE_MS = 10_000
const SETTLED_NOTICE_TITLE = 'Library Import'

// How a joined scan that ended without results is told to the user
const OTHER_SCAN_ENDS: Partial<Record<ScanServerState['kind'], string>> = {
  failed: 'failed',
  canceled: 'was canceled',
  invalid: 'is no longer known to the server',
}

// What the user is told when the page settled a waiting scan by itself. A scan that started its own
// after the joined one ended says whether that one failed, was canceled or is no longer known to the
// server (the task keeps only that the page started its own)
export function settledNoticeMessage(
  folderName: string,
  resolution: ScanResolvedAutomatically,
  otherScanEnd: ScanServerState['kind'],
): string {
  const outcome =
    resolution === 'joined'
      ? "joined the other scan's results"
      : resolution === 'started-after-wait'
        ? 'started after the other scan'
        : `the other scan ${OTHER_SCAN_ENDS[otherScanEnd] ?? OTHER_SCAN_ENDS.failed}: started your own`
  return `Scan of ${folderName}: settled automatically, ${outcome}`
}

export function announceSettledScan(
  folderName: string | null,
  resolution: ScanResolvedAutomatically,
  otherScanEnd: ScanServerState['kind'],
): void {
  useToast().info(
    SETTLED_NOTICE_TITLE,
    settledNoticeMessage(folderName || 'root folder', resolution, otherScanEnd),
    SETTLED_NOTICE_MS,
  )
}

const SETTLED_DETAILS: Record<ScanResolvedAutomatically, string> = {
  joined: "joined the other scan's results",
  'started-after-wait': 'started after the other scan',
  // The task keeps only that the page started its own, not whether the other scan failed or was
  // canceled
  'started-after-joined-scan-ended': 'the other scan ended without results, started your own',
}

// The sentence the Jobs page and the scan history give for a scan the page settled by itself
export function settledDetails(resolution: ScanResolvedAutomatically): string {
  return `Settled automatically: ${SETTLED_DETAILS[resolution]}`
}
