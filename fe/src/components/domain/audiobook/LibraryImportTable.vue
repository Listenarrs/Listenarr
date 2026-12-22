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
<template>
  <!-- The results' toolbar (count, sort) and table, drawn from the columns the page holds -->
  <div class="table-toolbar">
    <div class="table-summary">
      <span class="summary-pill">{{ columns.sortedItems.length }} items</span>
      <span class="summary-text">
        Sorted by {{ columns.currentSortLabel }} ({{ columns.sortDirectionLabel }})
      </span>
    </div>

    <div class="mobile-sort-controls">
      <label class="mobile-sort-control">
        <span>Sort</span>
        <select
          :value="columns.sortKey"
          class="sort-select"
          @change="columns.chooseSort(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="option in columns.sortOptions" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </label>

      <label class="mobile-sort-control">
        <span>Order</span>
        <select
          :value="columns.sortDirection"
          class="sort-select"
          @change="columns.chooseDirection(($event.target as HTMLSelectElement).value)"
        >
          <option value="asc">Ascending</option>
          <option value="desc">Descending</option>
        </select>
      </label>
    </div>
  </div>

  <div class="table-wrap">
    <table class="import-table" :style="{ minWidth: `${columns.tableMinWidth}px` }">
      <colgroup>
        <col class="col-check" />
        <col :style="{ width: `${columns.columnWidths.folder}px` }" />
        <col :style="{ width: `${columns.columnWidths.path}px` }" />
        <col :style="{ width: `${columns.columnWidths.format}px` }" />
        <col :style="{ width: `${columns.columnWidths.match}px` }" />
      </colgroup>

      <thead>
        <tr>
          <th class="col-check">
            <input
              type="checkbox"
              :checked="allMatchedSelected"
              :indeterminate="someSelected && !allMatchedSelected"
              @change="store.toggleSelectAll()"
              title="Select all matched"
            />
          </th>

          <th
            v-for="option in columns.sortOptions"
            :key="option.value"
            class="sortable-header"
            :class="{ [`col-${option.value}`]: option.value !== 'folder' }"
            :aria-sort="columns.getAriaSort(option.value)"
          >
            <button type="button" class="sort-button" @click="columns.setSort(option.value)">
              <span class="header-content">
                {{ option.label }}
                <component :is="columns.getSortIcon(option.value)" class="sort-icon" />
              </span>
            </button>
            <span
              class="resize-handle"
              :class="{ active: columns.resizingColumn === option.value }"
              @pointerdown="columns.startResize(option.value, $event)"
            />
          </th>
        </tr>
      </thead>

      <tbody>
        <LibraryImportRow v-for="item in columns.sortedItems" :key="item.id" :item="item" />
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import LibraryImportRow from '@/components/domain/audiobook/LibraryImportRow.vue'
import type { LibraryImportColumns } from '@/composables/useLibraryImportColumns'

defineProps<{ columns: LibraryImportColumns }>()

const store = useLibraryImportStore()

const allMatchedSelected = computed(() => {
  const matched = store.itemList.filter((item) => item.selectedMatch)
  return matched.length > 0 && matched.every((item) => item.selected)
})

const someSelected = computed(() => store.selectedCount > 0)
</script>

<style scoped src="./LibraryImportTable.css"></style>
