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
import type { LibraryImportItem } from '@/stores/libraryImport'

// The rows and search results the specs of Start Matching's automatic pick set up

// A scanned row as an `Author/Series/NN - Title` folder with correct embedded tags gives it
export function scannedBook(folder: string, title: string, author: string): LibraryImportItem {
  const fullPath = `/audiobooks/${author}/${folder}/01.mp3`
  return {
    id: fullPath,
    fullPath,
    sourceFiles: [fullPath],
    folderPath: `/audiobooks/${author}/${folder}`,
    relativePath: `${author}/${folder}`,
    folderName: folder,
    detectedTitle: title,
    detectedAuthor: author,
    detectedDurationSeconds: 36000,
    format: 'MP3',
    fileCount: 1,
    selectedMatch: null,
    hasSearched: false,
    isSearching: false,
    selected: false,
  }
}

export function result(asin: string, title: string, author?: string): SearchResult {
  return {
    asin,
    title,
    runtime: 600,
    // Title search results often carry authors without names (only the full record has them)
    authors: author ? [{ name: author }] : [{ asin: 'B000AUTHOR' }],
  } as SearchResult
}
