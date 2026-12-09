<!--
  Listenarr - Audiobook Management System
  Copyright (C) 2024-2026 Listenarr Contributors

  This program is free software: you can redistribute it and/or modify
  it under the terms of the GNU Affero General Public License as published
  by the Free Software Foundation, either version 3 of the License, or
  (at your option) any later version.

  This program is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
  GNU Affero General Public License for more details.

  You should have received a copy of the GNU Affero General Public License
  along with this program. If not, see <https://www.gnu.org/licenses/>.
-->
<!-- The grid of a list page (Activity, Jobs, ...): one header of columns, then the rows, maybe in
     sections; each row a card on mobile. Long lists can render only the rows in view (desktop). -->
<template>
  <div
    ref="container"
    :class="[
      'data-grid',
      `${classPrefix}-grid-container`,
      { 'is-static': !isVirtual, 'data-grid--min-width': !!minWidth },
    ]"
    :style="{
      '--data-grid-columns': columns.map((column) => column.width).join(' '),
      '--data-grid-min-width': minWidth,
    }"
    @scroll="isVirtual && updateVisibleRange()"
  >
    <div :class="['data-grid-header', `${classPrefix}-header`]">
      <div v-for="column in columns" :key="column.key" :class="`col-${column.key}`">
        {{ column.label }}
      </div>
    </div>
    <div
      :class="['data-grid-body-spacer', `${classPrefix}-body-spacer`, { 'is-static': !isVirtual }]"
      :style="isVirtual ? { height: `${entries.length * virtual!.rowHeight}px` } : undefined"
    >
      <div
        :class="['data-grid-body', `${classPrefix}-body`, { 'is-static': !isVirtual }]"
        :style="
          isVirtual ? { transform: `translateY(${range.start * virtual!.rowHeight}px)` } : undefined
        "
      >
        <!-- A row re-renders only when its memo keys change, when the page gives them (rows
             without sections) -->
        <template v-if="rowMemo">
          <div
            v-for="gridEntry in shownRows"
            :key="gridEntry.key"
            v-memo="rowMemo(gridEntry.row)"
            :class="['data-grid-row', `${classPrefix}-row`, rowClass?.(gridEntry.row)]"
            v-bind="rowAttrs?.(gridEntry.row)"
          >
            <div
              v-for="column in columns"
              :key="column.key"
              :class="cellClass(column)"
              :style="cellStyle(column)"
              :data-mobile-hidden="column.mobile === 'hidden' ? '' : undefined"
              :title="cellTitle(column, gridEntry.row)"
            >
              <slot :name="`cell-${column.key}`" :row="gridEntry.row">
                <template v-if="hasValue(gridEntry.row, column)">{{
                  cellValue(gridEntry.row, column)
                }}</template>
                <span v-else class="muted">-</span>
              </slot>
            </div>
          </div>
        </template>
        <template v-else>
          <template v-for="gridEntry in shownEntries" :key="gridEntry.key">
            <div
              v-if="gridEntry.kind === 'section'"
              :class="[
                'data-grid-section',
                `${classPrefix}-section`,
                `${classPrefix}-section--${gridEntry.id}`,
              ]"
              :data-testid="`${classPrefix}-section`"
            >
              {{ gridEntry.label }} ({{ gridEntry.count }})
            </div>
            <div
              v-else
              :class="['data-grid-row', `${classPrefix}-row`, rowClass?.(gridEntry.row)]"
              v-bind="rowAttrs?.(gridEntry.row)"
            >
              <div
                v-for="column in columns"
                :key="column.key"
                :class="cellClass(column)"
                :style="cellStyle(column)"
                :data-mobile-hidden="column.mobile === 'hidden' ? '' : undefined"
                :title="cellTitle(column, gridEntry.row)"
              >
                <slot :name="`cell-${column.key}`" :row="gridEntry.row">
                  <template v-if="hasValue(gridEntry.row, column)">{{
                    cellValue(gridEntry.row, column)
                  }}</template>
                  <span v-else class="muted">-</span>
                </slot>
              </div>
            </div>
          </template>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts" generic="T">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { logger } from '@/utils/logger'

export interface DataGridColumn {
  key: string
  label: string
  // Its width in the grid (a CSS grid track: "minmax(0, 2fr)", "40px"...)
  width: string
  // Where its cell goes on the mobile card (a grid column and row), or hidden there
  mobile?: { column: string; row: number; align?: 'end' } | 'hidden'
  // Centered (an action button)
  align?: 'center'
  // Text that wraps as a block rather than an ellipsis (a description)
  block?: boolean
  // Content that may overflow the cell (a progress bar, a button)
  overflow?: 'visible'
  // The row's field the cell shows when the page gives no slot for it (default: its key)
  field?: string
  // The cell's tooltip
  title?: (row: never) => string | undefined
}

export interface DataGridSection<R> {
  id: string
  label: string
  rows: R[]
}

const props = defineProps<{
  columns: DataGridColumn[]
  rows?: T[]
  sections?: DataGridSection<T>[]
  rowKey: (row: T) => string | number
  // The classes of the grid's parts: <prefix>-grid-container, -header, -body, -row, -section
  classPrefix: string
  rowClass?: (row: T) => unknown
  rowAttrs?: (row: T) => Record<string, string | undefined>
  // Render only the rows in view (fixed-height rows), on desktop. Rows only, not sections: every
  // entry is taken for a row of rowHeight
  virtual?: { rowHeight: number; buffer?: number }
  // v-memo keys of a row. Rows only, not sections: the memoized list renders no headings
  rowMemo?: (row: T) => unknown[]
  // Below this width the columns stop shrinking and the grid scrolls sideways (desktop)
  minWidth?: string
}>()

defineSlots<Record<`cell-${string}`, (props: { row: T }) => unknown>>()

if (props.sections && (props.virtual || props.rowMemo))
  logger.warn(
    'DataGrid: virtual and rowMemo work with rows only; with sections they are not applied as expected',
  )

type Entry =
  | { kind: 'section'; key: string; id: string; label: string; count: number }
  | { kind: 'row'; key: string | number; row: T }

const entries = computed<Entry[]>(() => {
  if (!props.sections)
    return (props.rows ?? []).map((row) => ({ kind: 'row', key: props.rowKey(row), row }))
  return props.sections
    .filter((section) => section.rows.length > 0)
    .flatMap((section) => [
      {
        kind: 'section' as const,
        key: `section:${section.id}`,
        id: section.id,
        label: section.label,
        count: section.rows.length,
      },
      ...section.rows.map((row) => ({ kind: 'row' as const, key: props.rowKey(row), row })),
    ])
})

// ─── Virtual scrolling (desktop) ────────────────────────────────────────────

const MOBILE_BREAKPOINT = 768
const container = ref<HTMLElement | null>(null)
const isMobile = ref(false)
const isVirtual = computed(() => !!props.virtual && !isMobile.value)
// Before the first measure: enough rows to fill a screen
const INITIAL_RENDERED_ROWS = 30
// Rows rendered beyond each edge of the view, unless the caller says otherwise
const DEFAULT_BUFFER_ROWS = 5
const range = ref({ start: 0, end: INITIAL_RENDERED_ROWS })

const shownEntries = computed(() =>
  isVirtual.value ? entries.value.slice(range.value.start, range.value.end) : entries.value,
)
const shownRows = computed(() =>
  shownEntries.value.filter(
    (gridEntry): gridEntry is Extract<Entry, { kind: 'row' }> => gridEntry.kind === 'row',
  ),
)

function updateLayoutMode() {
  if (typeof window === 'undefined') return
  isMobile.value =
    typeof window.matchMedia === 'function'
      ? window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`).matches
      : window.innerWidth <= MOBILE_BREAKPOINT
}

function updateVisibleRange() {
  if (!isVirtual.value) {
    range.value = { start: 0, end: entries.value.length }
    return
  }
  if (!container.value) return
  const rowHeight = props.virtual!.rowHeight
  const buffer = props.virtual!.buffer ?? DEFAULT_BUFFER_ROWS
  const firstRowInView = Math.floor(container.value.scrollTop / rowHeight)
  const inView = Math.ceil(container.value.clientHeight / rowHeight)
  range.value = {
    start: Math.max(0, firstRowInView - buffer),
    end: Math.min(firstRowInView + inView + buffer, entries.value.length),
  }
}

async function syncLayout() {
  await nextTick()
  updateVisibleRange()
}

function onResize() {
  updateLayoutMode()
  void syncLayout()
}

watch(
  () => entries.value.length,
  () => void syncLayout(),
)

onMounted(() => {
  updateLayoutMode()
  window.addEventListener('resize', onResize, { passive: true })
  void syncLayout()
})

onUnmounted(() => window.removeEventListener('resize', onResize))

// ─── Cells ──────────────────────────────────────────────────────────────────

function cellClass(column: DataGridColumn) {
  return [
    `col-${column.key}`,
    {
      'data-grid-cell--center': column.align === 'center',
      'data-grid-cell--block': column.block,
      'data-grid-cell--overflow': column.overflow === 'visible',
      'data-grid-cell--mobile-end':
        typeof column.mobile === 'object' && column.mobile.align === 'end',
    },
  ]
}

function cellStyle(column: DataGridColumn) {
  if (typeof column.mobile !== 'object') return undefined
  return { '--mobile-column': column.mobile.column, '--mobile-row': String(column.mobile.row) }
}

function cellTitle(column: DataGridColumn, row: T): string | undefined {
  return (column.title as ((row: T) => string | undefined) | undefined)?.(row)
}

function cellValue(row: T, column: DataGridColumn): unknown {
  return (row as Record<string, unknown>)[column.field ?? column.key]
}

function hasValue(row: T, column: DataGridColumn): boolean {
  const cell = cellValue(row, column)
  return cell !== undefined && cell !== null && cell !== ''
}
</script>

<style>
/* Not scoped: the page's cells (its slots) use the shared cell classes below */
.data-grid {
  position: relative;
  border: 1px solid rgba(255, 255, 255, 0.06);
  border-radius: 6px;
  background: #1e1e1e;
}

/* Rendering only the rows in view: the grid scrolls on its own */
.data-grid:not(.is-static) {
  height: calc(100vh - 200px);
  overflow-y: auto;
}

.data-grid-header,
.data-grid-row {
  display: grid;
  grid-template-columns: var(--data-grid-columns);
  align-items: center;
}

.data-grid--min-width {
  overflow-x: auto;
}

.data-grid--min-width .data-grid-header,
.data-grid--min-width .data-grid-row,
.data-grid--min-width .data-grid-section {
  min-width: var(--data-grid-min-width);
}

.data-grid-header {
  position: sticky;
  top: 0;
  z-index: 2;
  background: #252525;
  padding: 0.5rem 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.data-grid-header > div {
  padding: 0 0.75rem;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: #868e96;
  white-space: nowrap;
}

.data-grid-body-spacer {
  position: relative;
  width: 100%;
}

.data-grid-body {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  overflow: hidden;
}

.data-grid-body-spacer.is-static,
.data-grid-body.is-static {
  position: static;
}

.data-grid-section {
  padding: 0.5rem 0.75rem;
  background: #232323;
  border-bottom: 1px solid #333;
  color: #adb5bd;
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.data-grid-row {
  transition: background-color 0.15s;
}

.data-grid-row:hover {
  background-color: rgba(255, 255, 255, 0.03);
}

.data-grid-row > div {
  padding: 0.5rem 0.75rem;
  font-size: 0.85rem;
  color: #adb5bd;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: flex;
  align-items: center;
  align-self: stretch;
}

.data-grid-row > .data-grid-cell--block {
  display: block;
  line-height: 1.9;
}

.data-grid-row > .data-grid-cell--overflow {
  overflow: visible;
}

.data-grid-row > .data-grid-cell--center {
  justify-content: center;
  overflow: visible;
}

/* ─── Shared cell content ─── */

.data-grid .title-cell {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

.data-grid .title-text,
.data-grid .title-link {
  color: white;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.data-grid .title-link {
  text-decoration: none;
}

.data-grid .title-link:hover {
  color: #4dabf7;
}

.data-grid .progress-cell {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-width: 0;
}

.data-grid .progress-cell .progress-wrapper {
  flex: 1;
  min-width: 0;
}

.data-grid .muted {
  color: #495057;
  font-size: 0.8rem;
}

.data-grid .btn-danger-icon {
  background: none;
  border: none;
  color: #868e96;
  cursor: pointer;
  padding: 0.35rem;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.2s;
}

.data-grid .btn-danger-icon:hover {
  background: rgba(250, 82, 82, 0.15);
  color: #fa5252;
}

.data-grid .btn-danger-icon svg {
  width: 16px;
  height: 16px;
}

/* ─── Mobile: each row a card, its cells placed by their column ─── */

@media (max-width: 768px) {
  .data-grid {
    border: none;
    background: transparent;
  }

  .data-grid-header {
    display: none;
  }

  .data-grid--min-width .data-grid-row,
  .data-grid--min-width .data-grid-section {
    min-width: 0;
  }

  .data-grid-body-spacer {
    height: auto !important;
    position: static !important;
  }

  .data-grid-body {
    position: static !important;
    transform: none !important;
  }

  .data-grid-row {
    grid-template-columns: 1fr auto;
    gap: 0.3rem 0.5rem;
    padding: 0.75rem;
    margin-bottom: 0.5rem;
    background: #2a2a2a;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.06);
  }

  .data-grid-row:hover {
    background-color: #2f2f2f;
  }

  .data-grid-row > div {
    padding: 0;
    border: none;
    overflow: visible;
    white-space: normal;
    grid-column: var(--mobile-column, auto);
    grid-row: var(--mobile-row, auto);
    min-width: 0;
  }

  .data-grid-row > [data-mobile-hidden] {
    display: none;
  }

  .data-grid-row > .data-grid-cell--mobile-end {
    justify-content: flex-end;
    white-space: nowrap;
  }
}
</style>
