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
import type { ScanResolvedAutomatically } from '@/utils/libraryImportScanTask'

// How long the toast of a scan settled by itself stays: long enough to read a sentence
export const SETTLED_NOTICE_MS = 10_000
const SETTLED_NOTICE_TITLE = 'Library Import'

// What the user is told when the page settled a waiting scan by itself
export function settledNoticeMessage(
  folderName: string,
  resolution: ScanResolvedAutomatically,
): string {
  return `Scan of ${folderName}: settled automatically, ${SETTLED_DETAILS[resolution]}`
}

export function announceSettledScan(
  folderName: string | null,
  resolution: ScanResolvedAutomatically,
): void {
  useToast().info(
    SETTLED_NOTICE_TITLE,
    settledNoticeMessage(folderName || 'root folder', resolution),
    SETTLED_NOTICE_MS,
  )
}

// The start of this tab was answered joined: the scan of the folder another browser started is
// followed, and the user is told why the page shows a scan they did not start
export function announceJoinedScan(folderName: string | null): void {
  useToast().info(
    SETTLED_NOTICE_TITLE,
    `Another browser is already scanning ${folderName || 'root folder'}: following its scan`,
    SETTLED_NOTICE_MS,
  )
}

const SETTLED_DETAILS: Record<ScanResolvedAutomatically, string> = {
  'started-after-wait': 'started after the other scan',
}

// The sentence the Jobs page and the scan history give for a scan the page settled by itself
export function settledDetails(resolution: ScanResolvedAutomatically): string {
  return `Settled automatically: ${SETTLED_DETAILS[resolution]}`
}
