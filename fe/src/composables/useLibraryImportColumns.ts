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
import { computed, reactive, ref } from 'vue'
import { PhArrowDown, PhArrowUp, PhArrowsDownUp } from '@phosphor-icons/vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import {
  DEFAULT_LIBRARY_IMPORT_COLUMN_WIDTHS,
  LIBRARY_IMPORT_COLUMN_MIN_WIDTHS,
  sortLibraryImportItems,
  type LibraryImportColumnWidths,
  type LibraryImportResizableColumnKey,
  type LibraryImportSortDirection,
  type LibraryImportSortKey,
} from '@/utils/libraryImportTable'

// The Library Import results table's columns: how it is sorted, how wide each column is (resizable,
// kept in the browser), as one object the page holds (so the sort survives the table leaving and
// coming back) and the table draws
const COLUMN_WIDTH_STORAGE_KEY = 'listenarr.libraryImport.columnWidths.v1'
const MAX_COLUMN_WIDTH = 960
const MOBILE_TABLE_BREAKPOINT = 720

export function useLibraryImportColumns() {
  const store = useLibraryImportStore()
  const sortKey = ref<LibraryImportSortKey>('folder')
  const sortDirection = ref<LibraryImportSortDirection>('asc')
  const columnWidths = ref<LibraryImportColumnWidths>({ ...DEFAULT_LIBRARY_IMPORT_COLUMN_WIDTHS })
  const resizingColumn = ref<LibraryImportResizableColumnKey | null>(null)
  const sortOptions: Array<{ value: LibraryImportSortKey; label: string }> = [
    { value: 'folder', label: 'Book' },
    { value: 'path', label: 'Path' },
    { value: 'format', label: 'Format' },
    { value: 'match', label: 'Match' },
  ]

  const sortedItems = computed(() =>
    sortLibraryImportItems(store.itemList, sortKey.value, sortDirection.value),
  )

  const currentSortLabel = computed(
    () => sortOptions.find((option) => option.value === sortKey.value)?.label ?? 'Book',
  )

  const sortDirectionLabel = computed(() =>
    sortDirection.value === 'asc' ? 'ascending' : 'descending',
  )

  const tableMinWidth = computed(
    () =>
      44 +
      columnWidths.value.folder +
      columnWidths.value.path +
      columnWidths.value.format +
      columnWidths.value.match,
  )

  let resizeState: {
    key: LibraryImportResizableColumnKey
    startX: number
    startWidth: number
  } | null = null

  function setSort(column: LibraryImportSortKey) {
    if (sortKey.value === column) {
      sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc'
      return
    }

    sortKey.value = column
    sortDirection.value = 'asc'
  }

  function getSortIcon(column: LibraryImportSortKey) {
    if (sortKey.value !== column) return PhArrowsDownUp
    return sortDirection.value === 'asc' ? PhArrowUp : PhArrowDown
  }

  function getAriaSort(column: LibraryImportSortKey): 'ascending' | 'descending' | 'none' {
    if (sortKey.value !== column) return 'none'
    return sortDirection.value === 'asc' ? 'ascending' : 'descending'
  }

  // Resizing is the pointer's, in a page: nothing to resize where there is no window or document
  const hasPage = () => typeof window !== 'undefined' && typeof document !== 'undefined'

  function startResize(column: LibraryImportResizableColumnKey, event: PointerEvent) {
    if (!hasPage() || window.matchMedia(`(max-width: ${MOBILE_TABLE_BREAKPOINT}px)`).matches) {
      return
    }

    event.preventDefault()
    event.stopPropagation()

    resizeState = {
      key: column,
      startX: event.clientX,
      startWidth: columnWidths.value[column],
    }
    resizingColumn.value = column

    window.addEventListener('pointermove', handleResize)
    window.addEventListener('pointerup', stopResize)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  function handleResize(event: PointerEvent) {
    if (!resizeState) return

    const minWidth = LIBRARY_IMPORT_COLUMN_MIN_WIDTHS[resizeState.key]
    const nextWidth = Math.max(
      minWidth,
      Math.min(
        MAX_COLUMN_WIDTH,
        Math.round(resizeState.startWidth + event.clientX - resizeState.startX),
      ),
    )

    columnWidths.value = {
      ...columnWidths.value,
      [resizeState.key]: nextWidth,
    }
  }

  function stopResize() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', handleResize)
      window.removeEventListener('pointerup', stopResize)
    }

    if (resizeState) persistColumnWidths()

    resizeState = null
    resizingColumn.value = null
    if (typeof document === 'undefined') return
    document.body.style.removeProperty('cursor')
    document.body.style.removeProperty('user-select')
  }

  function loadColumnWidths() {
    try {
      const raw = localStorage.getItem(COLUMN_WIDTH_STORAGE_KEY)
      if (!raw) return

      const parsed = JSON.parse(raw) as Partial<Record<LibraryImportResizableColumnKey, unknown>>
      const nextWidths: LibraryImportColumnWidths = { ...DEFAULT_LIBRARY_IMPORT_COLUMN_WIDTHS }

      for (const key of Object.keys(nextWidths) as LibraryImportResizableColumnKey[]) {
        const candidate = Number(parsed[key])
        if (!Number.isFinite(candidate)) continue

        nextWidths[key] = Math.max(
          LIBRARY_IMPORT_COLUMN_MIN_WIDTHS[key],
          Math.min(MAX_COLUMN_WIDTH, Math.round(candidate)),
        )
      }

      columnWidths.value = nextWidths
    } catch {
      columnWidths.value = { ...DEFAULT_LIBRARY_IMPORT_COLUMN_WIDTHS }
    }
  }

  function persistColumnWidths() {
    try {
      localStorage.setItem(COLUMN_WIDTH_STORAGE_KEY, JSON.stringify(columnWidths.value))
    } catch {
      // Non-fatal: resizing still works for the current session.
    }
  }

  function chooseSort(column: string) {
    sortKey.value = column as LibraryImportSortKey
  }

  function chooseDirection(direction: string) {
    sortDirection.value = direction === 'desc' ? 'desc' : 'asc'
  }

  return reactive({
    sortOptions,
    sortedItems,
    currentSortLabel,
    sortDirectionLabel,
    sortKey,
    sortDirection,
    columnWidths,
    resizingColumn,
    tableMinWidth,
    setSort,
    chooseSort,
    chooseDirection,
    getSortIcon,
    getAriaSort,
    startResize,
    stopResize,
    loadColumnWidths,
  })
}

export type LibraryImportColumns = ReturnType<typeof useLibraryImportColumns>
