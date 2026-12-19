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
import type { JobEventId } from '@/services/jobEvents/jobEventTypes'

// "<bootTimestamp>-<count>": the order of the events of one job type. A newer boot is newer whatever the
// counts; within one boot the higher count is newer, and a type's counts are consecutive. Digits only
// on each side of the one dash, as the server writes it
const EVENT_ID_PATTERN = /^(\d+)-(\d+)$/

export function parseJobEventId(text: unknown): JobEventId | null {
  if (typeof text !== 'string') return null
  const match = EVENT_ID_PATTERN.exec(text)
  if (!match) return null
  return { boot: Number(match[1]), count: Number(match[2]) }
}

export function formatJobEventId(eventId: JobEventId): string {
  return `${eventId.boot}-${eventId.count}`
}

// Negative: a is older. Zero: the same event
export function compareJobEventIds(a: JobEventId, b: JobEventId): number {
  return a.boot !== b.boot ? a.boot - b.boot : a.count - b.count
}
