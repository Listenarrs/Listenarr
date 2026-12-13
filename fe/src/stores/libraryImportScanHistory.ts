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
import type { ScanTaskCore } from '@/stores/libraryImportScanTasks'
import { clearableScan, staleScanIds } from '@/utils/libraryImportScanStaleness'
import {
  rememberErasedScans,
  saveScanHistory,
  withScanStateLock,
} from '@/utils/libraryImportScanStorage'
import {
  type LibraryImportScanTask,
  SCAN_JOB_STALE_HISTORY_KEPT,
  sessionScansNewestFirst,
} from '@/utils/libraryImportScanTask'

// The earlier scans: their history, its trim, and erasing scans from it
export function installScanHistory(core: ScanTaskCore) {
  const { scanTask, scanHistory, scanTaskActive } = core

  // Erases one scan (the current one once it ended, or an earlier one): from the job log and the
  // scan history alike, one list for both
  function dismissScan(jobExternalId: string) {
    deleteScans([jobExternalId])
  }

  // Erases these scans, from the job log and the scan history alike. A running one stays, and so does
  // one whose cancel the server has not answered: erased, it would never be sent again
  function deleteScans(jobExternalIds: string[]) {
    return withScanStateLock(() => {
      core.syncSharedState()
      _eraseScans(jobExternalIds)
    })
  }

  function _eraseScans(jobExternalIds: string[]) {
    const toErase = new Set(
      jobExternalIds.filter((jobExternalId) => clearableScan(core.scanOf(jobExternalId))),
    )
    const currentScanTask = scanTask.value
    const currentErased =
      !!currentScanTask && !scanTaskActive.value && toErase.has(currentScanTask.jobExternalId)
    const historyErased = scanHistory.value.some((historyScanTask) =>
      toErase.has(historyScanTask.jobExternalId),
    )
    // The server's job list must not bring back what the user erased
    rememberErasedScans([
      ...(currentErased ? [currentScanTask.jobExternalId] : []),
      ...scanHistory.value
        .filter((historyScanTask) => toErase.has(historyScanTask.jobExternalId))
        .map((historyScanTask) => historyScanTask.jobExternalId),
    ])
    if (currentErased) core.clearTask()
    if (historyErased)
      _saveHistory(
        scanHistory.value.filter((historyScanTask) => !toErase.has(historyScanTask.jobExternalId)),
      )
  }

  // The latest scan of a folder kept in this browser, the one that started last, whichever browser
  // ran it (running, or how it ended), whatever folder is shown
  function latestScanOf(folderId: number): LibraryImportScanTask | null {
    return (
      sessionScansNewestFirst(scanTask.value, scanHistory.value).find(
        (candidateScanTask) => candidateScanTask.rootFolderId === folderId,
      ) ?? null
    )
  }

  // Saved trimmed: the stale scans beyond SCAN_JOB_STALE_HISTORY_KEPT are erased (remembered as
  // erased, like Dismiss, so the server's job list does not bring them back), the current scan
  // counted when it is stale (but never erased)
  function _saveHistory(
    historyToSave: LibraryImportScanTask[],
    currentScanTask: LibraryImportScanTask | null = scanTask.value,
  ) {
    const staleIds = staleScanIds(sessionScansNewestFirst(currentScanTask, historyToSave))
    let staleKept = currentScanTask && staleIds.has(currentScanTask.jobExternalId) ? 1 : 0
    const trimmedIds: string[] = []
    const history = historyToSave.filter((historyScanTask) => {
      if (!staleIds.has(historyScanTask.jobExternalId)) return true
      if (staleKept < SCAN_JOB_STALE_HISTORY_KEPT) {
        staleKept += 1
        return true
      }
      trimmedIds.push(historyScanTask.jobExternalId)
      return false
    })
    rememberErasedScans(trimmedIds)
    scanHistory.value = history
    saveScanHistory(history)
  }

  core.saveHistory = _saveHistory
  return { dismissScan, deleteScans, latestScanOf }
}
