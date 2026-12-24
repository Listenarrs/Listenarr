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

// What the user hid (the cog's dismissed jobs, the Jobs page's Dismiss and Clear stale), kept for the
// tab's session and told to the browser's other tabs, where it is applied as a union. The server knows
// nothing of it: hiding is the user's own, so a resync cannot bring a job back

const sharedKeys = new Map<string, Ref<string[]>>()

function load(storageKey: string): string[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(saved) ? saved.filter((key) => typeof key === 'string') : []
  } catch {
    return []
  }
}

function save(storageKey: string, keys: string[]) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(keys))
  } catch {
    /* non-fatal */
  }
}

// One state per storage key, shared by everything that reads it
export function useHiddenKeys(storageKey: string) {
  let keys = sharedKeys.get(storageKey)
  if (!keys) {
    const created = ref<string[]>(load(storageKey))
    keys = created
    sharedKeys.set(storageKey, created)
    getInternalChannel().onEvent((event) => {
      if (event.kind !== 'NotificationsDismissed' || event.menu !== storageKey) return
      const missing = event.keys.filter((key) => !created.value.includes(key))
      if (missing.length === 0) return
      created.value = [...created.value, ...missing]
      save(storageKey, created.value)
    })
  }
  const shared = keys

  // keep: which of the keys are still worth keeping (those of jobs that can come back); the others are
  // forgotten, so the list does not grow for good
  function hide(newKeys: string[], keep: (key: string) => boolean = () => true) {
    const added = newKeys.filter((key) => !shared.value.includes(key))
    const kept = [...new Set([...shared.value, ...newKeys])].filter(keep)
    shared.value = kept
    save(storageKey, kept)
    if (added.length > 0)
      getInternalChannel().send({ kind: 'NotificationsDismissed', menu: storageKey, keys: added })
  }

  return { keys: shared, hide }
}
