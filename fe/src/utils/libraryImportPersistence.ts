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
import type { SearchResult } from '@/types'
import type { ImportMatchAssessment, LibraryImportItem } from '@/utils/libraryImportItems'

// The matches a user made in Library Import, kept in the browser per root folder so a reload keeps them

export type PersistedEntry = {
  selectedMatch: SearchResult | null
  hasSearched: boolean
  selected: boolean
  matchError?: string
  matchAssessment?: ImportMatchAssessment
}

function storageKey(folderId: number): string {
  return `listenarr-import-matches-${folderId}`
}

export function persistMatches(folderId: number, items: Record<string, LibraryImportItem>): void {
  const state: Record<string, PersistedEntry> = {}
  for (const [path, item] of Object.entries(items)) {
    state[path] = {
      selectedMatch: item.selectedMatch,
      hasSearched: item.hasSearched,
      selected: item.selected,
      matchError: item.matchError,
      matchAssessment: item.matchAssessment,
    }
  }
  try {
    localStorage.setItem(storageKey(folderId), JSON.stringify(state))
  } catch {
    /* non-fatal */
  }
}

export function loadPersistedMatches(folderId: number): Record<string, PersistedEntry> {
  try {
    const raw = localStorage.getItem(storageKey(folderId))
    if (!raw) return {}
    return JSON.parse(raw) as Record<string, PersistedEntry>
  } catch {
    return {}
  }
}
