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
import type { LibraryImportScanTask } from '@/stores/libraryImport'

export interface ScanFailureDescription {
  reason: string
  description: string
}

// The server's reasons (UnmatchedScanFailureReason), and the page's own: a scan that could not
// start or that the server no longer knows (described by the error the page got), and one the
// server never received (a reload or the network interrupted its start)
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
  'scan-failed': {
    reason: 'Scan failed',
    description: 'An unexpected error occurred. Review the server logs for details.',
  },
}

export function describeScanFailure(
  task: Pick<LibraryImportScanTask, 'error' | 'errorReason'>,
): ScanFailureDescription {
  if (task.errorReason === 'start-failed')
    return { reason: 'Scan could not start', description: task.error ?? 'The request failed.' }
  if (task.errorReason === 'start-interrupted')
    return {
      reason: 'Scan interrupted',
      description:
        'The page was reloaded, or the network failed, while the scan was starting, and the server never received it. Scan again to see the results.',
    }
  if (task.errorReason === 'scan-lost')
    return {
      reason: 'Scan lost',
      description: task.error ?? 'The server no longer knows this scan.',
    }
  return FAILURES[task.errorReason ?? ''] ?? FAILURES['scan-failed']!
}
