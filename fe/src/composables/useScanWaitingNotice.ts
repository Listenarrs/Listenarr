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

// A scan this tab started waits for the user (it joined another browser's scan, or queued behind
// another job), and the user is not on Library Import, whose modal says so there: a toast that leads
// to the scan's folder, where the modal asks. Once per scan in this tab; never in a tab that only
// found the scan waiting (another tab's start, a reload), which have the Jobs page and the modal
export function useScanWaitingNotice(): void {
  const store = useLibraryImportStore()
  const route = useRoute()
  const toast = useToast()
  const notifiedScans = new Set<string>()

  const scanNeedingAttention = computed(() => {
    const waitingScan = store.scanTask
    if (!waitingScan?.waitingForUser) return null
    if (store.waitingAnsweredFor !== waitingScan.jobExternalId) return null
    return route.name === 'library-import' ? null : waitingScan
  })

  watch(
    scanNeedingAttention,
    (waitingScan) => {
      if (!waitingScan || notifiedScans.has(waitingScan.jobExternalId)) return
      notifiedScans.add(waitingScan.jobExternalId)
      toast.warning(ATTENTION_NOTICE_TITLE, ATTENTION_NOTICE_MESSAGE, ATTENTION_NOTICE_MS, {
        label: ATTENTION_NOTICE_LINK_LABEL,
        to: { name: 'library-import', query: { rootFolder: String(waitingScan.rootFolderId) } },
      })
    },
    { immediate: true },
  )
}
