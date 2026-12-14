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
import { defineStore } from 'pinia'
import { computed, watch } from 'vue'
import { getJobEventService } from '@/services/jobEvents'
import { getBrowserId, getSessionId } from '@/services/jobEvents/jobEventIdentity'
import { createScanJobs } from '@/stores/libraryImportScanJobs'
import { useAuthStore } from '@/stores/auth'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { randomUuid } from '@/utils/uuid'

// The Library Import scans of this tab: the model fed by the tab's job event service. The service is
// started by the app once the user is signed in (startSyncing)
const JOB_TYPE = 'UnmatchedScan'

// A folder is the same whatever the slashes at its end or their direction (the server writes its path
// as it was saved, the page compares them as text)
const folderPathKey = (folderPath: string) => folderPath.replace(/\\/g, '/').replace(/\/+$/, '')

export const useScanJobsStore = defineStore('scanJobs', () => {
  const service = getJobEventService()
  const rootFolders = useRootFoldersStore()

  function folderRef(folder: { id: number; name: string; path: string } | undefined) {
    return folder ? { id: folder.id, name: folder.name, path: folder.path } : null
  }

  const scanJobs = createScanJobs({
    own: () => ({ browserId: getBrowserId(), sessionId: getSessionId() }),
    folderOfPath: (path) =>
      folderRef(
        rootFolders.folders.find((folder) => folderPathKey(folder.path) === folderPathKey(path)),
      ),
    folderOfId: (id) => folderRef(rootFolders.folders.find((folder) => folder.id === id)),
    command: (command, payload) => service.command(JOB_TYPE, command, payload),
    query: (query, payload) => service.query(JOB_TYPE, query, payload),
    now: () => Date.now(),
    newJobId: randomUuid,
    storage: sessionStorage,
  })

  // A scan names its folder by path: the folders are loaded before the scans are fetched (any page can
  // be the first, and only Library Import loads them otherwise)
  let loadingFolders: Promise<void> | null = null
  async function ensureFolders() {
    if (rootFolders.folders.length > 0) return
    loadingFolders ??= rootFolders.load().finally(() => {
      loadingFolders = null
    })
    await loadingFolders
  }

  service.registerType(JOB_TYPE, {
    applyEvent: scanJobs.applyEvent,
    resync: async () => {
      await ensureFolders()
      return scanJobs.resync()
    },
  })

  // The service listens while a user is signed in, once the app asked for it: it stops when they sign
  // out and syncs from scratch when they sign in again
  const auth = useAuthStore()
  let wanted = false
  watch(
    () => auth.user.authenticated,
    (authenticated) => {
      if (!authenticated) service.stop()
      else if (wanted) service.start()
    },
    // At once: the page may be signed out and in again within the same task
    { flush: 'sync' },
  )

  return {
    jobs: computed(() => scanJobs.jobs),
    jobOf: scanJobs.jobOf,
    onChange: scanJobs.onChange,
    start: scanJobs.start,
    cancel: scanJobs.cancel,
    acknowledge: scanJobs.acknowledge,
    fail: scanJobs.fail,
    startSyncing: () => {
      wanted = true
      service.start()
    },
  }
})
