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
import {
  BROWSER_ID_STORAGE_KEY,
  SESSION_ID_STORAGE_KEY,
} from '@/services/jobEvents/jobEventConstants'
import { randomUuid } from '@/utils/uuid'

// Who a tab is for the server, on every command: the browser (localStorage, one id for all its tabs) and
// the tab (sessionStorage: it survives a reload of the tab, every other tab has its own; a tab the
// browser duplicates copies it, and that rare case counts both as one tab). Two random ids, no
// personal data

// What storage is blocked for: an id for the life of the page, so the tab still has one
const idsOfThisPage = new Map<string, string>()

// The server refuses any other id (400 invalid_payload): a stored value that is no UUID (an older
// version, another script) is replaced
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function idKept(storage: Storage | undefined, key: string): string {
  try {
    const kept = storage?.getItem(key)
    if (kept && UUID_PATTERN.test(kept)) return kept
    const made = randomUuid()
    storage?.setItem(key, made)
    return made
  } catch {
    let pageId = idsOfThisPage.get(key)
    if (!pageId) {
      pageId = randomUuid()
      idsOfThisPage.set(key, pageId)
    }
    return pageId
  }
}

export function getBrowserId(storage: Storage | undefined = safeStorage('localStorage')): string {
  return idKept(storage, BROWSER_ID_STORAGE_KEY)
}

export function getSessionId(storage: Storage | undefined = safeStorage('sessionStorage')): string {
  return idKept(storage, SESSION_ID_STORAGE_KEY)
}

// Reading the storage object itself can throw (a blocked cookie setting)
function safeStorage(name: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return globalThis[name]
  } catch {
    return undefined
  }
}
