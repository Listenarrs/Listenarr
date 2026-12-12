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
import { computed, ref, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'

// Library Import's scan controls and its address: what the address asks for (a folder, a scan),
// the address following the folder shown, Scan (one scan at a time: the running scan's modal) and
// Cancel Scan (a joined scan's question). Kept out of the page so it stays readable
export function useLibraryImportScanControls({
  selectedFolderId,
  requestedFolderMissing,
  folderListReady,
}: {
  // The folder picked in the page's list
  selectedFolderId: Ref<number | null>
  // The address named a root folder that doesn't exist (any more)
  requestedFolderMissing: Ref<boolean>
  // The page has its folder list and has read the address (see the page's mount)
  folderListReady: Ref<boolean>
}) {
  const store = useLibraryImportStore()
  const rootFoldersStore = useRootFoldersStore()
  const route = useRoute()
  const router = useRouter()

  // What the address asks for: a folder, and maybe a scan of it. A request that can't be met (a
  // folder removed since) or must happen once (a scan) is then taken out of the address, so a reload
  // doesn't ask again.
  function readAddressRequest() {
    const requestedId = Number(route.query.rootFolder)
    const requestedFolder = rootFoldersStore.folders.find((f) => f.id === requestedId) ?? null
    // An old link may name a folder removed since: open as usual on the default one, and say so
    const missing = route.query.rootFolder !== undefined && !requestedFolder
    const scanRequested = requestedFolder !== null && route.query.scan === '1'
    if (missing) {
      void router.replace({ query: { ...route.query, rootFolder: undefined, scan: undefined } })
    } else if (route.query.scan === '1') {
      void router.replace({ query: { ...route.query, scan: undefined } })
    }
    return { requestedFolder, missing, scanRequested }
  }

  // Another folder asked for while the page is open (a job's link, the address edited): the router
  // keeps the page, so it shows that folder itself. The address names the folder shown (see
  // showFolderInAddress), so a request for it changes nothing.
  watch(
    () => [route.name, route.query.rootFolder, route.query.scan] as const,
    async ([routeName, requestedRootFolder, scanRequest], previousRoute) => {
      if (!folderListReady.value || routeName !== 'library-import') return
      // Only the scan request taken out of the address (the page did it, once the scan asked for):
      // the folder is the one being scanned, not to be loaded over it
      const [, previousRootFolder, previousScanRequest] = previousRoute ?? []
      if (
        requestedRootFolder === previousRootFolder &&
        previousScanRequest === '1' &&
        scanRequest === undefined
      )
        return
      // A scan asked for no folder: nothing to scan, taken out of the address
      if (requestedRootFolder === undefined) {
        if (scanRequest === '1') void router.replace({ query: { ...route.query, scan: undefined } })
        return
      }
      const { requestedFolder, missing, scanRequested } = readAddressRequest()
      requestedFolderMissing.value = missing
      if (!requestedFolder) return
      if (scanRequested) {
        await scanFolder(requestedFolder.id)
        return
      }
      if (
        selectedFolderId.value === requestedFolder.id &&
        store.rootFolderId === requestedFolder.id
      )
        return
      selectedFolderId.value = requestedFolder.id
      await store.initFromRootFolder(requestedFolder.id)
    },
  )

  // The address names the folder shown, so a link to another folder always changes it
  function showFolderInAddress(folderId: number) {
    if (route.query.rootFolder === String(folderId)) return
    void router.replace({ query: { ...route.query, rootFolder: String(folderId) } })
  }

  // One scan at a time: while one runs, whichever tab or browser started it, Scan says so instead.
  // The modal belongs to that scan (its id): gone with it, never shown for the next one
  const scanRunningShownFor = ref<string | null>(null)

  function showScanRunning() {
    scanRunningShownFor.value = store.scanTask?.jobExternalId ?? null
  }

  watch(
    () => store.scanTask?.jobExternalId,
    (currentScanId) => {
      if (currentScanId !== scanRunningShownFor.value) scanRunningShownFor.value = null
    },
  )

  // The scan starts waiting for the user (its start was answered joined or queued): the waiting
  // modal asks the question, which supersedes the notice that a scan is running
  watch(
    () => !!store.scanTask?.waitingForUser,
    (waiting) => {
      if (waiting) scanRunningShownFor.value = null
    },
  )

  // Starts the scan; one that started nothing met a scan running (another tab may have started it
  // since the page looked), which the page then shows
  async function scanOrShowRunning(folderId: number) {
    if (store.scanTaskActive) {
      showScanRunning()
      return
    }
    const started = await store.triggerScan(folderId)
    if (!started && store.scanTaskActive) showScanRunning()
  }

  async function startScan() {
    if (!selectedFolderId.value) return
    requestedFolderMissing.value = false
    await scanOrShowRunning(selectedFolderId.value)
  }

  // Shows the folder and scans it (a request from the address); while a scan runs, the folder is
  // shown and the page says a scan is already running
  async function scanFolder(folderId: number) {
    selectedFolderId.value = folderId
    if (store.scanTaskActive && store.rootFolderId !== folderId)
      void store.initFromRootFolder(folderId)
    await scanOrShowRunning(folderId)
  }

  // The running scan's folder shown: where it runs, then its results
  async function followRunningScan() {
    scanRunningShownFor.value = null
    const followedScan = store.scanTask
    if (!followedScan) return
    selectedFolderId.value = followedScan.rootFolderId
    showFolderInAddress(followedScan.rootFolderId)
    if (store.rootFolderId !== followedScan.rootFolderId)
      await store.initFromRootFolder(followedScan.rootFolderId)
  }

  // A scan another browser started (this page's start joined it): canceling it stops it there too,
  // so the user confirms first. The question belongs to that scan: it goes when another scan replaces
  // it, and its answer cancels that scan or nothing
  const cancelJoinedAskedFor = ref<string | null>(null)

  // The scan ended meanwhile (the other browser canceled it, or it finished), or another one replaced
  // it: nothing left to ask about
  watch(
    () => [store.scanTask?.jobExternalId, store.scanTaskActive] as const,
    ([currentScanId, active]) => {
      if (!active || currentScanId !== cancelJoinedAskedFor.value) cancelJoinedAskedFor.value = null
    },
  )

  function requestCancelScan() {
    const canceledScan = store.scanTask
    if (!canceledScan) return
    // Still waiting for it: the scan it joined is another browser's, and canceling here stops no
    // one's job but this page's own start, so nothing to ask
    if (canceledScan.joined && !canceledScan.waitingForUser) {
      cancelJoinedAskedFor.value = canceledScan.jobExternalId
      return
    }
    void store.cancelScan(canceledScan.jobExternalId)
  }

  function confirmCancelJoined() {
    const canceledScanId = cancelJoinedAskedFor.value
    cancelJoinedAskedFor.value = null
    if (canceledScanId) void store.cancelScan(canceledScanId)
  }

  // What the scan of the folder shown is waiting for, when it is not simply scanning: the user's
  // choice (see the waiting modal), or the server's answer to the cancel
  const SCAN_WAITING_FOR_USER_NOTICE = 'Waiting for your choice'
  const SCAN_CANCELING_NOTICE = 'Canceling…'
  const CANCEL_ON_ITS_WAY_REASON = 'The cancel is on its way to the server'
  // Another browser's scan of the folder shown is not the page's current scan, so Cancel Scan can't
  // reach it: it is canceled from the Jobs page, which asks first (it stops it for that browser too)
  const ELSEWHERE_SCAN_CANCEL_REASON =
    'Another browser started this scan: cancel it from the Jobs page, where you are asked first'
  const scanOfAnotherFolderReason = (folderName: string | null) =>
    `The scan running is of ${folderName ?? 'another folder'}: show that folder to cancel it`
  const folderScanNotice = computed(() => {
    const shownScan = store.scanTask
    if (!shownScan || shownScan.rootFolderId !== store.rootFolderId) return null
    if (shownScan.status === 'canceling') return SCAN_CANCELING_NOTICE
    return shownScan.waitingForUser ? SCAN_WAITING_FOR_USER_NOTICE : null
  })
  // Cancel Scan can't be pressed again while the first cancel is unanswered
  // (and it works on the folder being scanned only: on another one the user is told why)
  const cancelScanBlockedReason = computed(() => {
    const shownScan = store.scanTask
    if (shownScan?.status === 'canceling') return CANCEL_ON_ITS_WAY_REASON
    const shownFolderIsBeingScannedHere =
      !!shownScan && store.scanTaskActive && shownScan.rootFolderId === store.rootFolderId
    if (store.elsewhereScanning && !shownFolderIsBeingScannedHere)
      return ELSEWHERE_SCAN_CANCEL_REASON
    if (shownScan && store.scanTaskActive && shownScan.rootFolderId !== store.rootFolderId)
      return scanOfAnotherFolderReason(shownScan.folderName)
    return undefined
  })

  return {
    folderScanNotice,
    cancelScanBlockedReason,
    readAddressRequest,
    showFolderInAddress,
    scanRunningShownFor,
    startScan,
    scanFolder,
    followRunningScan,
    cancelJoinedAskedFor,
    requestCancelScan,
    confirmCancelJoined,
  }
}
