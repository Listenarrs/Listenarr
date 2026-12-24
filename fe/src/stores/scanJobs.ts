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
import { computed, ref, watch } from 'vue'
import { getJobEventService } from '@/services/jobEvents'
import { getBrowserId, getSessionId } from '@/services/jobEvents/jobEventIdentity'
import { createScanJobs } from '@/stores/libraryImportScanJobs'
import { useAuthStore } from '@/stores/auth'
import { useRootFoldersStore } from '@/stores/rootFolders'
import { randomUuid } from '@/utils/uuid'
import type { SavedUnmatchedResponse, UnmatchedFilesResponse } from '@/types'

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
    reloadFolders: () => loadFolders(),
    requestResync: (reason) => service.requestResync(JOB_TYPE, reason),
    command: (command, payload) => service.command(JOB_TYPE, command, payload),
    query: (query, payload) => service.query(JOB_TYPE, query, payload),
    now: () => Date.now(),
    newJobId: randomUuid,
    storage: sessionStorage,
  })

  // A scan names its folder by path: the folders are loaded before the scans are fetched (any page can
  // be the first, and only Library Import loads them otherwise)
  let loadingFolders: Promise<void> | null = null
  // Loads them (once at a time); rejects when they could not be read, for the store does not tell a failure
  // from a list with no folder, and a failure must fail the sync, not empty the scans
  async function loadFolders() {
    loadingFolders ??= rootFolders.load().finally(() => {
      loadingFolders = null
    })
    await loadingFolders
    // A load another page made after ours supersedes it, and the store keeps the outcome of the one before
    // until that one ends: it is loaded again, so the outcome read is of a load that was not overtaken
    while (rootFolders.loading) await rootFolders.load()
    if (rootFolders.loadFailed) throw new Error('The root folders could not be loaded')
  }
  async function ensureFolders() {
    if (rootFolders.folders.length > 0) return
    await loadFolders()
  }

  // Whether the scans were fetched at least once: the first fetch is the tab opening, the later ones
  // follow a reconnection or a restart
  let fetchedOnce = false
  // Reactive: what a page that reveals changes reads, to tell the list it opens on from news
  const synced = ref(false)
  const resyncListeners = new Set<(first: boolean) => void>()
  const signOutListeners = new Set<() => void>()
  let markFirstSyncDone: () => void = () => undefined
  let firstSyncDone = Promise.resolve()
  // Moves at every sign-out: a fetch begun before it must not mark the next user's tab as synced
  let signedInSince = 0
  // The tab has no scans fetched yet: a page waits for the first fetch
  function awaitFirstSync() {
    // A page that waited on the old promise goes on (it checks again what it needs): nobody would settle it
    markFirstSyncDone()
    fetchedOnce = false
    synced.value = false
    firstSyncDone = new Promise<void>((resolve) => {
      markFirstSyncDone = resolve
    })
  }
  awaitFirstSync()

  service.registerType(JOB_TYPE, {
    applyEvent: scanJobs.applyEvent,
    onStop: () => {
      scanJobs.reset()
      signedInSince++
      // What the pages hold of the scans of this tab (a start waiting, a failed one) is the user's too
      signOutListeners.forEach((listener) => listener())
      awaitFirstSync()
    },
    resync: async (isCurrent) => {
      const since = signedInSince
      try {
        await ensureFolders()
        const answer = await scanJobs.resync(isCurrent)
        // A sign-out overtook the fetch: nothing was written, nobody is told
        if (!isCurrent()) return answer
        // The scans are as the server has them: what shows its results asks about them too
        const first = !fetchedOnce
        fetchedOnce = true
        resyncListeners.forEach((listener) => listener(first))
        return answer
      } finally {
        // Answered or not: a page waiting for the first fetch goes on with what the tab has (not one
        // that began before a sign-out: it is no fetch for the next user)
        if (since === signedInSince) {
          synced.value = true
          markFirstSyncDone()
        }
      }
    },
  })

  // The service listens while a user is signed in, whenever they signed in (a page loaded signed out is
  // signed in from the login page, with no reload): it stops when they sign out and syncs from scratch
  // when they sign in again. The app starts it at once for a server that asks nobody to sign in
  const auth = useAuthStore()
  watch(
    () => auth.user.authenticated,
    (authenticated) => {
      if (!authenticated) service.stop()
      else service.start()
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
    // A folder's saved results and the latest scan of it, and the results of one scan
    folderResults: (rootFolderId: number) =>
      service.query(JOB_TYPE, 'folderResults', { rootFolderId }) as Promise<SavedUnmatchedResponse>,
    results: (jobExternalId: string) =>
      service.query(JOB_TYPE, 'results', { jobExternalId }) as Promise<UnmatchedFilesResponse>,
    // Resolves once the scans were fetched for the first time (a page that reads them waits for it)
    whenSynced: () => firstSyncDone,
    synced: computed(() => synced.value),
    onResynced: (listener: (first: boolean) => void) => {
      resyncListeners.add(listener)
      return () => resyncListeners.delete(listener)
    },
    onSignedOut: (listener: () => void) => {
      signOutListeners.add(listener)
      return () => signOutListeners.delete(listener)
    },
    startSyncing: () => service.start(),
  }
})
