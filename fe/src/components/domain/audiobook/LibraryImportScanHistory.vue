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
  <div class="scan-history">
    <button
      type="button"
      class="scan-history-toggle"
      data-testid="scan-history-toggle"
      :aria-expanded="open ? 'true' : 'false'"
      aria-controls="library-import-scan-history"
      @click="open = !open"
    >
      {{ open ? 'Hide' : 'Show' }} scan history ({{ SHOWN }} last)
      <PhCaretUp v-if="open" :size="14" data-testid="scan-history-arrow-up" />
      <PhCaretDown v-else :size="14" data-testid="scan-history-arrow-down" />
    </button>

    <div v-if="open" id="library-import-scan-history" class="scan-history-list">
      <p v-if="shown.length === 0" class="scan-history-empty" data-testid="scan-history-empty">
        No scans yet
      </p>
      <ul v-else>
        <li
          v-for="task in shown"
          :key="task.id"
          class="scan-history-item"
          :class="`scan-history-item--${task.status}`"
          data-testid="scan-history-item"
        >
          <component
            :is="iconOf(task)"
            class="scan-history-icon"
            :class="{ 'ph-spin': isActive(task) }"
            :size="15"
          />
          <div class="scan-history-text">
            <p>
              <strong>{{ folderName(task) }}</strong>
              <span class="scan-history-result">{{ resultOf(task) }}</span>
              <span class="scan-history-time">{{ timeOf(task) }}</span>
            </p>
            <p
              v-if="task.status === 'failed'"
              class="scan-history-error"
              data-testid="scan-history-error"
            >
              {{ describeScanFailure(task).description }}
            </p>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  PhCaretDown,
  PhCaretUp,
  PhCheckCircle,
  PhProhibit,
  PhSpinner,
  PhWarning,
} from '@phosphor-icons/vue'
import type { LibraryImportScanTask } from '@/stores/libraryImport'
import { describeScanFailure } from '@/utils/libraryImportScanFailure'

const SHOWN = 10

const props = defineProps<{
  // Newest first
  scans: LibraryImportScanTask[]
  folderName: (task: LibraryImportScanTask) => string
}>()

const open = ref(false)
const shown = computed(() => props.scans.slice(0, SHOWN))

function isActive(task: LibraryImportScanTask): boolean {
  return task.status === 'starting' || task.status === 'running'
}

function iconOf(task: LibraryImportScanTask) {
  if (isActive(task)) return PhSpinner
  if (task.status === 'done') return PhCheckCircle
  if (task.status === 'failed') return PhWarning
  return PhProhibit
}

function resultOf(task: LibraryImportScanTask): string {
  if (isActive(task)) return 'Scanning...'
  if (task.status === 'done')
    return task.itemCount === 1 ? '1 unmatched book' : `${task.itemCount ?? 0} unmatched books`
  if (task.status === 'failed') return `Failed: ${describeScanFailure(task).reason}`
  return 'Canceled'
}

function clock(isoString: string): string {
  return new Date(isoString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function timeOf(task: LibraryImportScanTask): string {
  return isActive(task) || !task.finishedAt
    ? `started at ${clock(task.startedAt)}`
    : `at ${clock(task.finishedAt)}`
}
</script>

<style scoped>
.scan-history {
  margin-top: 0.75rem;
}

.scan-history-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.25rem 0;
  border: 0;
  background: transparent;
  color: #9aa3b2;
  font-size: 0.85rem;
  cursor: pointer;
}

.scan-history-toggle:hover {
  color: #e0e0e0;
}

.scan-history-list {
  margin-top: 0.5rem;
  border: 1px solid #333;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.03);
}

.scan-history-list ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.scan-history-empty {
  margin: 0;
  padding: 0.6rem 0.9rem;
  color: #888;
  font-size: 0.85rem;
}

.scan-history-item {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  padding: 0.5rem 0.9rem;
  border-top: 1px solid #2a2a2a;
}

.scan-history-item:first-child {
  border-top: 0;
}

.scan-history-icon {
  flex-shrink: 0;
  margin-top: 0.1rem;
  color: #9aa3b2;
}

.scan-history-item--done .scan-history-icon {
  color: #22c55e;
}

.scan-history-item--failed .scan-history-icon {
  color: #ef4444;
}

.scan-history-text {
  min-width: 0;
}

.scan-history-text p {
  margin: 0;
  color: #e0e0e0;
  font-size: 0.85rem;
}

.scan-history-result {
  margin-left: 0.4rem;
}

.scan-history-time {
  margin-left: 0.4rem;
  color: #777;
  font-size: 0.8rem;
}

.scan-history-text .scan-history-error {
  margin-top: 0.2rem;
  color: #ef4444;
  font-size: 0.8rem;
}
</style>
