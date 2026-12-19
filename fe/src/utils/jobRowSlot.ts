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

// How long a row's room takes to open (a job entering a section) or to close (a job leaving it) on
// the Jobs page: the only size change allowed there, the rows below sliding with it. A UX decision;
// tests set it to 0 (rooms open and close at once).
export const jobRowSlot = { ms: 200 }

// What the room takes now: none for a user who asked the system for less motion
export function jobRowSlotMs(): number {
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  return reducedMotion ? 0 : jobRowSlot.ms
}
