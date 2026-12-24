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
import { computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useToast } from '@/services/toastService'
import { useLibraryImportStore } from '@/stores/libraryImport'

// Long enough to be seen on any page, the user has a decision to make
const ATTENTION_NOTICE_MS = 15_000
const ATTENTION_NOTICE_TITLE = 'Library Import'
const ATTENTION_NOTICE_MESSAGE = 'A Library Import scan needs your attention'
const ATTENTION_NOTICE_LINK_LABEL = 'Review the scan'
// The scans this tab told the user about, kept with the tab's session: a reload keeps the session, so
// the tab is still the one that started the scan, and must not tell the user a second time
const NOTIFIED_SCANS_KEY = 'listenarr.scanWaitingNotice.notified'

function readNotifiedScans(): Set<string> {
  try {
    const kept = JSON.parse(sessionStorage.getItem(NOTIFIED_SCANS_KEY) ?? '[]')
    return new Set(Array.isArray(kept) ? kept.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

function keepNotifiedScans(notified: Set<string>) {
  try {
    sessionStorage.setItem(NOTIFIED_SCANS_KEY, JSON.stringify([...notified]))
  } catch {
    // Storage refused: the tab tells again after a reload, which is harmless
  }
}

// A scan this tab started waits for the user (it is queued behind another job), and the user is not
// on Library Import, whose modal says so there: a toast that leads to the scan's folder, where the
// modal asks. Once per scan in this tab, reloads included; never in a tab that only found the scan waiting (another
// tab's start, a reload), which have the Jobs page and the modal
export function useScanWaitingNotice(): void {
  const store = useLibraryImportStore()
  const route = useRoute()
  const toast = useToast()
  const notifiedScans = readNotifiedScans()
  // The toast still on screen: closed when the scan no longer needs the user, so its link does not
  // lead to a folder with no question left
  let shownToastId: string | null = null

  const scanNeedingAttention = computed(() => {
    const waitingScan = store.scanTask
    if (!waitingScan?.waitingForUser) return null
    if (store.waitingAnsweredFor !== waitingScan.jobExternalId) return null
    return route.name === 'library-import' ? null : waitingScan
  })

  watch(
    scanNeedingAttention,
    (waitingScan) => {
      // Back on Library Import the scan still waits (its modal asks): the toast stays until the wait
      // ends (below) or it times out
      if (!waitingScan) return
      if (notifiedScans.has(waitingScan.jobExternalId)) return
      notifiedScans.add(waitingScan.jobExternalId)
      keepNotifiedScans(notifiedScans)
      shownToastId = toast.warning(
        ATTENTION_NOTICE_TITLE,
        ATTENTION_NOTICE_MESSAGE,
        ATTENTION_NOTICE_MS,
        {
          label: ATTENTION_NOTICE_LINK_LABEL,
          to: { name: 'library-import', query: { rootFolder: String(waitingScan.rootFolderId) } },
        },
      )
    },
    { immediate: true },
  )

  // Whatever way the wait ends (the answer in this tab or another, the scan's end, on any page), the
  // toast closes
  watch(
    () => !!store.scanTask?.waitingForUser,
    (waiting) => {
      if (waiting || !shownToastId) return
      toast.dismiss(shownToastId)
      shownToastId = null
    },
  )
}
