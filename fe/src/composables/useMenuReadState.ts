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
import { ref, type Ref } from 'vue'
import { getInternalChannel } from '@/services/jobEvents'
import type { HeaderMenuItem } from '@/types/headerMenu'

// What a header menu counts as read: an item is read under its title, so a new title (a job that
// ends) counts again while a progress or message update doesn't; readKey replaces both when given.
// The fields are the header menu item's own (types/headerMenu), so the two cannot drift
export type ReadableMenuItem = Pick<HeaderMenuItem, 'id' | 'title' | 'countsAsUnread' | 'readKey'>

const READ_KEYS_KEPT = 200

// One read state per storage key, shared by everything that reads the same items (the Jobs cog and
// the Jobs page): what one marks read, the others see at once
const readStates = new Map<string, Ref<string[]>>()

function readKeyOf(menuItem: ReadableMenuItem): string {
  return menuItem.readKey ?? `${menuItem.id}\n${menuItem.title}`
}

function loadReadKeys(storageKey: string): string[] {
  try {
    const savedReadKeys = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(savedReadKeys)
      ? savedReadKeys.filter((key) => typeof key === 'string')
      : []
  } catch {
    return []
  }
}

function saveReadKeys(storageKey: string, keys: string[]) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(keys))
  } catch {
    /* non-fatal */
  }
}

// The items read, kept for the browser session under storageKey, shared by every user of the key, and
// told to the browser's other tabs (what they read comes back the same way, as a union)
export function useMenuReadState(storageKey: string) {
  let readKeys = readStates.get(storageKey)
  if (!readKeys) {
    // Loaded once per key: a later user shares what earlier ones marked, even unsaved (storage full)
    const created = ref<string[]>(loadReadKeys(storageKey))
    readKeys = created
    readStates.set(storageKey, created)
    getInternalChannel().onEvent((event) => {
      if (event.kind !== 'NotificationsRead' || event.menu !== storageKey) return
      const missing = event.keys.filter((key) => !created.value.includes(key))
      if (missing.length === 0) return
      created.value = [...created.value, ...missing].slice(-READ_KEYS_KEPT)
      saveReadKeys(storageKey, created.value)
    })
  }
  const sharedReadKeys = readKeys

  const countedItems = (menuItems: readonly ReadableMenuItem[]) =>
    menuItems.filter((menuItem) => menuItem.countsAsUnread !== false)

  function unreadCount(menuItems: readonly ReadableMenuItem[]): number {
    const read = new Set(sharedReadKeys.value)
    return countedItems(menuItems).filter((menuItem) => !read.has(readKeyOf(menuItem))).length
  }

  function markRead(menuItems: readonly ReadableMenuItem[]) {
    const keys = countedItems(menuItems).map(readKeyOf)
    if (keys.every((key) => sharedReadKeys.value.includes(key))) return
    const others = sharedReadKeys.value.filter((key) => !keys.includes(key))
    sharedReadKeys.value = [...others, ...keys].slice(-READ_KEYS_KEPT)
    saveReadKeys(storageKey, sharedReadKeys.value)
    getInternalChannel().send({ kind: 'NotificationsRead', menu: storageKey, keys })
  }

  // What would be marked read: a list that changes only when this does needs no new marking
  const shownReadKeys = (menuItems: readonly ReadableMenuItem[]) =>
    countedItems(menuItems).map(readKeyOf).join('\0')

  return { unreadCount, markRead, shownReadKeys }
}
