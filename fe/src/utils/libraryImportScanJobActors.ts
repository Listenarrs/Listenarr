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
import type { JobEventOrigin } from '@/services/jobEvents/jobEventTypes'

// What the server records of who acted on a scan, read for what a tab shows and does. Nothing is guessed
// from the tab's own memory: the two ids come from the server's origin, joinedBy and triggeredBy

export interface ScanActors {
  origin: JobEventOrigin | null
  joinedBy: JobEventOrigin[]
}

export type ScanTagLabel = 'This browser' | 'Joined' | 'Another browser'

// This browser's own scan whatever its tab, else the scan its start joined, else another browser's
export function scanTag(scan: ScanActors, own: JobEventOrigin): ScanTagLabel {
  if (scan.origin?.browserId === own.browserId) return 'This browser'
  if (scan.joinedBy.some((joiner) => joiner.browserId === own.browserId)) return 'Joined'
  return 'Another browser'
}

// A change the tab triggered is one it already shows: it plays no reveal. A change of another tab,
// another browser or the server does
export function isOwnChange(triggeredBy: JobEventOrigin | null, own: JobEventOrigin): boolean {
  return triggeredBy?.sessionId === own.sessionId
}

// Who a cancel came from, when it was not the tab's own: another browser's, or another tab of this one
export function canceledFrom(
  triggeredBy: JobEventOrigin | null,
  own: JobEventOrigin,
): 'another browser' | 'another tab' | null {
  if (!triggeredBy || triggeredBy.sessionId === own.sessionId) return null
  return triggeredBy.browserId === own.browserId ? 'another tab' : 'another browser'
}

// The tab that started or joined the scan: the only one that shows its one-off toasts
export function isStarterTab(scan: ScanActors, own: JobEventOrigin): boolean {
  return (
    scan.origin?.sessionId === own.sessionId ||
    scan.joinedBy.some((joiner) => joiner.sessionId === own.sessionId)
  )
}
