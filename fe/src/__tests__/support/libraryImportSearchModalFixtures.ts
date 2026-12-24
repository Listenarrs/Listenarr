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

// The rows and the record the specs of the manual match modal search for

export const alchemised = {
  id: 'C:\\incoming\\Alchemised.m4b',
  fullPath: 'C:\\incoming\\Alchemised.m4b',
  sourceFiles: ['C:\\incoming\\Alchemised.m4b'],
  folderPath: 'C:\\incoming',
  relativePath: 'Alchemised',
  folderName: 'Alchemised',
  detectedTitle: 'Alchemised',
  detectedAuthor: 'SenLinYu',
  format: 'M4B',
  fileCount: 1,
  selectedMatch: null,
  hasSearched: false,
  isSearching: false,
  selected: false,
}

export const primalHunter = {
  ...alchemised,
  id: '/incoming/PH4/01.mp3',
  fullPath: '/incoming/PH4/01.mp3',
  sourceFiles: ['/incoming/PH4/01.mp3'],
  folderPath: '/incoming/PH4',
  relativePath: 'PH4',
  folderName: 'Primal Hunter 4',
  detectedTitle: 'The Primal Hunter 4',
  detectedAuthor: 'Zogarth',
  format: 'MP3',
}

export const primalHunter4 = {
  asin: 'B0BK9W82PQ',
  title: 'Primal Hunter 4',
  authors: [{ name: 'Zogarth' }],
} as unknown as SearchResult
