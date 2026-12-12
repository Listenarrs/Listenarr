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
import type { UnmatchedFilesResponse, UnmatchedScanBlockedBy } from '@/types'
import { SCAN_CANCELED_ELSEWHERE, SCAN_CANCELED_HERE } from '@/utils/libraryImportScanFailure'
import type { LibraryImportScanTask } from '@/utils/libraryImportScanTask'

// What the server says a scan job is, whichever of its answers said it (status, results, cancel,
// the refusal of a start): the page shows it and never infers it
export type ScanServerState =
  | { kind: 'queued'; blockedBy?: UnmatchedScanBlockedBy }
  | { kind: 'running' }
  | { kind: 'completed'; response: UnmatchedFilesResponse }
  | { kind: 'failed'; error: string | null; reason: string }
  | { kind: 'canceled' }
  | { kind: 'replaced'; replacedBy?: string }
  | { kind: 'expired' }
  // The server has no trace of the job (a 404): it restarted, or the job was forgotten
  | { kind: 'invalid' }

export type ScanServerStatusKind =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'canceled'
  | 'replaced'
  | 'expired'

const SERVER_STATUS_KINDS: Record<string, ScanServerStatusKind> = {
  Queued: 'queued',
  Processing: 'running',
  Completed: 'completed',
  Failed: 'failed',
  Canceled: 'canceled',
  Replaced: 'replaced',
  Expired: 'expired',
}

// The state a server status names (UnmatchedScanStatus), null for anything else
export function serverStatusKind(serverStatus: unknown): ScanServerStatusKind | null {
  return typeof serverStatus === 'string' ? (SERVER_STATUS_KINDS[serverStatus] ?? null) : null
}

// What a server state turns a scan into when the job ended there (or is gone): null while the job
// goes on, and for a completed one, which the module that has the rows shows through its results.
// canceledHere: this browser canceled it, the other cancels came from another browser
export function endedScanPatch(
  state: Exclude<ScanServerState, { kind: 'queued' | 'running' | 'completed' }>,
  canceledHere: boolean,
  endedAt: string,
): Partial<LibraryImportScanTask>
export function endedScanPatch(
  state: ScanServerState,
  canceledHere: boolean,
  endedAt: string,
): Partial<LibraryImportScanTask> | null
export function endedScanPatch(
  state: ScanServerState,
  canceledHere: boolean,
  endedAt: string,
): Partial<LibraryImportScanTask> | null {
  switch (state.kind) {
    case 'failed':
      return {
        status: 'failed',
        error: state.error,
        errorReason: state.reason,
        finishedAt: endedAt,
      }
    case 'canceled':
      return {
        status: 'canceled',
        error: null,
        errorReason: canceledHere ? SCAN_CANCELED_HERE : SCAN_CANCELED_ELSEWHERE,
        finishedAt: endedAt,
      }
    case 'replaced':
      return { status: 'replaced', replacedBy: state.replacedBy }
    case 'expired':
      return { status: 'expired' }
    case 'invalid':
      return { status: 'invalid' }
    default:
      return null
  }
}
