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
import { staleScanIds } from '@/utils/libraryImportScanStaleness'
import { saveScanHistory, withScanStateLock } from '@/utils/libraryImportScanStorage'
import {
  type LibraryImportScanTask,
  SCAN_JOB_STALE_HISTORY_KEPT,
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
  // one whose cancel the server has not confirmed: erased, it would never be sent again
  function deleteScans(jobExternalIds: string[]) {
    return withScanStateLock(() => {
      core.syncSharedState()
      _eraseScans(jobExternalIds)
    })
  }

  function _eraseScans(jobExternalIds: string[]) {
    const toErase = new Set(
      jobExternalIds.filter((jobExternalId) => !core.scanOf(jobExternalId)?.cancelUnconfirmed),
    )
    const currentScanTask = scanTask.value
    const currentErased =
      !!currentScanTask && !scanTaskActive.value && toErase.has(currentScanTask.jobExternalId)
    const historyErased = scanHistory.value.some((historyScanTask) =>
      toErase.has(historyScanTask.jobExternalId),
    )
    if (currentErased) core.clearTask()
    if (historyErased)
      _saveHistory(
        scanHistory.value.filter((historyScanTask) => !toErase.has(historyScanTask.jobExternalId)),
      )
  }

  // The latest scan of a folder kept in this browser (running, or how it ended), whatever folder is
  // shown
  function latestScanOf(folderId: number): LibraryImportScanTask | null {
    const tasks = [...(scanTask.value ? [scanTask.value] : []), ...scanHistory.value]
    const latest = tasks.find((candidateScanTask) => candidateScanTask.rootFolderId === folderId)
    // A scan once replaced stays stale: not its folder's scan any more, even with its newer one erased
    return latest && !latest.stale ? latest : null
  }

  // Saved trimmed: the stale scans beyond SCAN_JOB_STALE_HISTORY_KEPT are erased, the current scan
  // counted when it is stale (but never erased)
  function _saveHistory(
    historyToSave: LibraryImportScanTask[],
    currentScanTask: LibraryImportScanTask | null = scanTask.value,
  ) {
    // A scan the server may not have yet replaces nothing (replacesEarlierScans)
    const staleIds = staleScanIds([...(currentScanTask ? [currentScanTask] : []), ...historyToSave])
    let staleKept = currentScanTask && staleIds.has(currentScanTask.jobExternalId) ? 1 : 0
    const history = historyToSave.filter((historyScanTask) => {
      if (!staleIds.has(historyScanTask.jobExternalId)) return true
      if (staleKept < SCAN_JOB_STALE_HISTORY_KEPT) {
        staleKept += 1
        return true
      }
      // Kept beyond the cap until its cancel is confirmed: erased, it would never be sent again
      return !!historyScanTask.cancelUnconfirmed
    })
    // Stale is final: marked, so it stays stale whatever happens to the scan that replaced it
    const markedHistory = history.map((historyScanTask) =>
      staleIds.has(historyScanTask.jobExternalId) && !historyScanTask.stale
        ? { ...historyScanTask, stale: true }
        : historyScanTask,
    )
    scanHistory.value = markedHistory
    saveScanHistory(markedHistory)
    core.armExpiryTimer()
  }

  core.saveHistory = _saveHistory
  core.eraseScans = _eraseScans
  return { dismissScan, deleteScans, latestScanOf }
}
