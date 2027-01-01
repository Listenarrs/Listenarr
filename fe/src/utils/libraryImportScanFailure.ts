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
import {
  type LibraryImportScanTask,
  UNMATCHED_SCAN_START_UNANSWERED,
} from '@/utils/libraryImportScanTask'

export interface ScanFailureDescription {
  reason: string
  description: string
}

// Why a scan ended canceled: by this tab, by another tab of this browser, or by another browser (the
// server's event says whose cancel it was)
export const SCAN_CANCELED_HERE = 'canceled-here'
export const SCAN_CANCELED_OTHER_TAB = 'canceled-other-tab'
export const SCAN_CANCELED_ELSEWHERE = 'canceled-elsewhere'
// Why a scan the tab held as active ended failed: the server restarted and no longer lists it. The page's
// own reason, the server said nothing of it
export const SCAN_SERVER_RESTARTED = 'server-restarted'

const CANCELED_HERE: ScanFailureDescription = {
  reason: 'Scan canceled',
  description: 'You canceled this scan. Scan again to see the results of this folder.',
}
const CANCELED_OTHER_TAB: ScanFailureDescription = {
  reason: 'Scan canceled from another tab',
  description:
    'This scan was canceled from another tab. Scan again to see the results of this folder.',
}
const CANCELED_ELSEWHERE: ScanFailureDescription = {
  reason: 'Scan canceled from another browser',
  description:
    'This scan was canceled from another browser. Scan again to see the results of this folder.',
}

// The server's reasons (UnmatchedScanFailureReason), and the page's own: a scan that could not
// start (described by the error the page got), and one whose start the server never answered
const FAILURES: Record<string, ScanFailureDescription> = {
  'folder-inaccessible': {
    reason: 'Folder not accessible',
    description:
      'Listenarr could not open this root folder safely. Check that it exists and that Listenarr has permission to read it.',
  },
  'folder-changed': {
    reason: 'Folder changed during the scan',
    description: 'Files or folders changed while they were being read. Run the scan again.',
  },
  'folder-unavailable': {
    reason: 'Folder became unavailable',
    description:
      'The folder stopped responding during the scan. Check the disk or network mount, then run the scan again.',
  },
  [SCAN_SERVER_RESTARTED]: {
    reason: 'The server restarted during this scan',
    description:
      'The server restarted while this folder was being scanned, and the scan was lost with it. Scan again to see the results of this folder.',
  },
  'scan-failed': {
    reason: 'Scan failed',
    description: 'An unexpected error occurred. Review the server logs for details.',
  },
}

// Why a scan ended without results: it failed, or it was canceled (said like a failure, with who
// canceled it)
export function describeScanFailure(
  task: Pick<LibraryImportScanTask, 'error' | 'errorReason'> &
    Partial<Pick<LibraryImportScanTask, 'status' | 'startRefused'>>,
): ScanFailureDescription {
  if (task.status === 'canceled') {
    if (task.errorReason === SCAN_CANCELED_ELSEWHERE) return CANCELED_ELSEWHERE
    return task.errorReason === SCAN_CANCELED_OTHER_TAB ? CANCELED_OTHER_TAB : CANCELED_HERE
  }
  if (task.errorReason === 'start-failed')
    return { reason: 'Scan could not start', description: task.error ?? 'The request failed.' }
  if (task.errorReason === UNMATCHED_SCAN_START_UNANSWERED)
    return {
      reason: 'Scan could not start',
      description:
        'The server did not answer the start of this scan, even after several tries. Scan again once the connection is back.',
    }
  // Refused at its start: the server's own words say what is wrong with the folder
  if (task.errorReason === 'folder-inaccessible' && task.startRefused && task.error)
    return { reason: FAILURES['folder-inaccessible']!.reason, description: task.error }
  return FAILURES[task.errorReason ?? ''] ?? FAILURES['scan-failed']!
}
