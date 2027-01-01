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
    role="table"
    :aria-label="label"
    :aria-rowcount="isVirtual ? entries.length + 1 : undefined"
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
    <div
      :class="['data-grid-header', `${classPrefix}-header`]"
      role="row"
      :aria-rowindex="isVirtual ? 1 : undefined"
    >
      <div
        v-for="column in columns"
        :key="column.key"
        role="columnheader"
        :aria-label="column.labelHidden ? column.label : undefined"
        :class="`col-${column.key}`"
      >
        <span v-if="column.labelHidden" class="data-grid-label-hidden" aria-hidden="true">{{
          column.label
        }}</span>
        <template v-else>{{ column.label }}</template>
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
        <!-- One template for rows and headings. v-memo can't be switched off, so memoKeys gives a
             plain grid keys that never match: it re-renders every time -->
        <!-- eslint-disable vue/no-useless-template-attributes -- Vue's compiler reads the memo of a v-for from its template -->
        <template
          v-for="(gridEntry, shownAt) in shownEntries"
          :key="gridEntry.key"
          v-memo="memoKeys(gridEntry, shownAt)"
        >
          <div
            v-if="gridEntry.kind === 'section'"
            role="row"
            :aria-rowindex="rowIndexOf(shownAt)"
            :class="[
              'data-grid-section',
              `${classPrefix}-section`,
              `${classPrefix}-section--${gridEntry.id}`,
              gridEntry.slot && `data-grid-section--${gridEntry.slot}`,
            ]"
            :data-testid="`${classPrefix}-section`"
            :title="gridEntry.note ? sectionHeading(gridEntry) : undefined"
          >
            <span role="cell" :aria-colspan="columns.length">{{ sectionHeading(gridEntry) }}</span>
          </div>
          <div
            v-else
            role="row"
            :aria-rowindex="rowIndexOf(shownAt)"
            :class="['data-grid-row', `${classPrefix}-row`, rowClass?.(gridEntry.row)]"
            v-bind="rowAttrs?.(gridEntry.row)"
          >
            <div
              v-for="column in columns"
              :key="column.key"
              role="cell"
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
            <!-- Whatever a page lays across the whole row (Jobs: the state bar): a cell of its own, for
                 only cells sit under a row. It adds no box: what it holds lays out as the row's own -->
            <div
              v-if="$slots['row-footer']"
              role="cell"
              class="data-grid-row-footer"
              :aria-colspan="columns.length"
              :aria-hidden="rowFooterDecorative ? 'true' : undefined"
            >
              <slot name="row-footer" :row="gridEntry.row" />
            </div>
          </div>
        </template>
        <!-- eslint-enable vue/no-useless-template-attributes -->
      </div>
    </div>
  </div>
</template>

<script setup lang="ts" generic="T">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { logger } from '@/utils/logger'
// Not scoped: the page's cells (its slots) use the shared cell classes
import './dataGrid.css'

export interface DataGridColumn {
  key: string
  label: string
  // Its name for screen readers only: a column of icons too narrow for a visible heading
  labelHidden?: boolean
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
  // The number the heading shows, when it is not the number of rows (rooms closing hold rows too)
  count?: number
  // The heading is opening or closing (its room), for the page's styles
  slot?: 'opening' | 'closing'
  // Said after the count in the heading (the whole heading is then its tooltip, for a narrow grid)
  note?: string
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
  // v-memo keys of a row: it re-renders only when one of them changes
  rowMemo?: (row: T) => unknown[]
  // Below this width the columns stop shrinking and the grid scrolls sideways (desktop)
  minWidth?: string
  // Its name for assistive technology (the page's)
  label?: string
  // What the row footer holds is only to look at (Jobs: the state bar and the change line, which the
  // page's announcer says): assistive technology skips its cell
  rowFooterDecorative?: boolean
}>()

defineSlots<
  Record<`cell-${string}`, (props: { row: T }) => unknown> & {
    'row-footer'?: (props: { row: T }) => unknown
  }
>()

if (props.sections && props.virtual)
  logger.warn(
    'DataGrid: virtual works with rows only; with sections the headings take a row height',
  )

type Entry =
  | {
      kind: 'section'
      key: string
      id: string
      label: string
      count: number
      slot?: 'opening' | 'closing'
      note?: string
    }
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
        count: section.count ?? section.rows.length,
        slot: section.slot,
        note: section.note,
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

// The v-memo keys of an entry: a heading's own text, a row's keys from the page, and for a row
// of a page without keys a new object, which never equals the last render's. Vue keeps the memo of a
// line by its place among those drawn, and scrolling gives that place another line: the place it
// says in the table (aria-rowindex) is among the keys
function memoKeys(gridEntry: Entry, shownAt: number): unknown[] {
  const place = rowIndexOf(shownAt)
  if (gridEntry.kind === 'section')
    return [gridEntry.label, gridEntry.count, gridEntry.slot, gridEntry.note, place]
  return props.rowMemo ? [...props.rowMemo(gridEntry.row), place] : [{}]
}

// A line's place in the table, the header being the first row: only said when the lines in view are
// drawn alone, where the browser cannot count them
function rowIndexOf(shownAt: number): number | undefined {
  return isVirtual.value ? range.value.start + shownAt + 2 : undefined
}

function sectionHeading(section: { label: string; count: number; note?: string }): string {
  const heading = `${section.label} (${section.count})`
  return section.note ? `${heading} · ${section.note}` : heading
}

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
