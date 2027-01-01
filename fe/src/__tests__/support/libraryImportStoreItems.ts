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

// Rows of the Library Import store the specs of its matching and its import set up

export function unsearchedItem(id: string, detectedAsin?: string) {
  return {
    id,
    fullPath: id,
    sourceFiles: [id],
    folderPath: '/incoming/AlterWorld',
    relativePath: 'AlterWorld',
    folderName: 'AlterWorld',
    detectedTitle: 'AlterWorld',
    detectedAsin,
    format: 'MP3',
    fileCount: 1,
    selectedMatch: null,
    hasSearched: false,
    isSearching: false,
    selected: false,
  }
}

export function savedMatchWithoutRegion(store: { items: unknown; action: unknown }) {
  store.items = {
    '/incoming/Princess/01.mp3': {
      ...unsearchedItem('/incoming/Princess/01.mp3'),
      // saved before regions were recorded
      selectedMatch: {
        title: 'A Princess of Mars',
        asin: 'B008DFUGCQ',
        authors: [],
      } as unknown as SearchResult,
      hasSearched: true,
      selected: true,
    },
  }
  store.action = 'none'
}
