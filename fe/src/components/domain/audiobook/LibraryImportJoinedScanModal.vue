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
<!-- A Scan of this page joined a scan of the folder already running (started from another tab or
     browser): keep following it, or cancel it and start a new one. Once it ends, the modal stays,
     says how it ended (revealed like Repair's results), and offers to close or to scan again. -->
<template>
  <ConfirmModal
    :visible="true"
    :title="title"
    :confirm-label="endedStatus ? 'Start a new scan' : 'Cancel it and start a new scan'"
    :cancel-label="endedStatus ? 'Close' : 'Keep following it'"
    :danger="true"
    :actions-disabled="reveal.isRevealing.value"
    size="md"
    data-testid="joined-scan-modal"
    @confirm="emit('replace')"
    @cancel="emit('keep')"
  >
    <div
      class="joined-scan"
      :class="{ 'joined-scan-revealing': reveal.isRevealing.value }"
      :style="{
        '--joined-scan-reveal-hold': `${resultsReveal.holdMs}ms`,
        '--joined-scan-reveal-fade': `${resultsReveal.fadeMs}ms`,
      }"
      :aria-busy="reveal.isRevealing.value"
    >
      <p class="joined-scan-text">{{ text }}</p>
      <dl class="joined-scan-details">
        <dt>Folder</dt>
        <dd>{{ folderName }}</dd>
        <dt>Path</dt>
        <dd>{{ folderPath }}</dd>
        <dt>Started</dt>
        <dd>{{ startedClock }}</dd>
        <dt>Status</dt>
        <dd>{{ statusLabel }}</dd>
      </dl>
      <!-- How it ended, over the details coming out of grey, then fading out -->
      <p
        v-if="reveal.isRevealing.value"
        class="joined-scan-reveal"
        :class="endedStatus === 'done' ? 'joined-scan-reveal-done' : 'joined-scan-reveal-other'"
        data-testid="joined-scan-reveal"
      >
        <PhCheckCircle v-if="endedStatus === 'done'" :size="20" weight="fill" />
        <PhWarningCircle v-else :size="20" weight="fill" />
        {{ revealText }}
      </p>
    </div>
  </ConfirmModal>
</template>

<script setup lang="ts">
import { computed, watch } from 'vue'
import { PhCheckCircle, PhWarningCircle } from '@phosphor-icons/vue'
import { ConfirmModal } from '@/components/feedback'
import { useResultsReveal } from '@/composables/useResultsReveal'
import { resultsReveal } from '@/utils/resultsReveal'
import type { JoinedScan, LibraryImportScanTask } from '@/stores/libraryImport'

const props = defineProps<{
  joinedScan: JoinedScan
  // The page's task for the joined scan: running, or how it ended
  joinedTask: LibraryImportScanTask | null
  folderName: string
  folderPath: string
}>()

const emit = defineEmits<{
  // Close: the page goes on following the scan, or shows how it ended
  (event: 'keep'): void
  // Cancel it if it still runs, and start a new scan of the folder
  (event: 'replace'): void
}>()

// The server's statuses of a scan the start joined, as the page says them
const RUNNING_STATUS_LABELS: Record<string, string> = {
  Queued: 'Waiting',
  Processing: 'Running',
}

type EndedStatus = 'done' | 'failed' | 'canceled'

const ENDED_STATUS_LABELS: Record<EndedStatus, string> = {
  done: 'Done',
  failed: 'Failed',
  canceled: 'Canceled',
}

const ENDED_TITLES: Record<EndedStatus, string> = {
  done: 'This scan is done',
  failed: 'This scan failed',
  canceled: 'This scan was canceled',
}

const RUNNING_TEXT =
  'Your scan joined it instead of starting a new one. It may have been started from another tab or browser; canceling it stops it there too.'
const DONE_TEXT =
  'Close to see its results, or start a new scan of the folder: its results will then be stale.'
const NOT_DONE_TEXT = 'Close to see why, or start a new scan of the folder.'

const reveal = useResultsReveal()

// How the joined scan ended; null while it runs
const endedStatus = computed<EndedStatus | null>(() => {
  const status = props.joinedTask?.status
  return status === 'done' || status === 'failed' || status === 'canceled' ? status : null
})

// It ended while the modal was open: how is revealed, as Repair reveals its results
watch(endedStatus, (ended, before) => {
  if (ended && !before) reveal.start()
})

const title = computed(() =>
  endedStatus.value ? ENDED_TITLES[endedStatus.value] : 'This folder was already being scanned',
)

const text = computed(() => {
  if (!endedStatus.value) return RUNNING_TEXT
  return endedStatus.value === 'done' ? DONE_TEXT : NOT_DONE_TEXT
})

const statusLabel = computed(() =>
  endedStatus.value
    ? ENDED_STATUS_LABELS[endedStatus.value]
    : (RUNNING_STATUS_LABELS[props.joinedScan.status] ?? props.joinedScan.status),
)

const startedClock = computed(() =>
  new Date(props.joinedScan.enqueuedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  }),
)

const revealText = computed(() => {
  if (endedStatus.value !== 'done') return `Scan ${endedStatus.value}`
  const itemCount = props.joinedTask?.itemCount ?? 0
  return `Scan done: ${itemCount} unmatched ${itemCount === 1 ? 'book' : 'books'}`
})
</script>

<style scoped>
.joined-scan {
  position: relative;
}

.joined-scan-text {
  margin: 0 0 0.75rem;
}

.joined-scan-details {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.35rem 1rem;
  margin: 0;
}

.joined-scan-details dt {
  color: #888;
}

.joined-scan-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}

/* Repair's reveal: the new content comes out of grey while the line saying how it ended stays
   readable, then fades out; nothing can be clicked meanwhile (styles/base/animations.css) */
.joined-scan-revealing .joined-scan-text,
.joined-scan-revealing .joined-scan-details {
  animation: results-unveil var(--joined-scan-reveal-fade) ease-out var(--joined-scan-reveal-hold)
    both;
}

.joined-scan-reveal {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  margin: 0;
  font-weight: 600;
  animation: results-fade var(--joined-scan-reveal-fade) ease-in var(--joined-scan-reveal-hold) both;
}

.joined-scan-reveal-done {
  color: var(--status-success);
}

.joined-scan-reveal-other {
  color: var(--status-warning);
}

@media (prefers-reduced-motion: reduce) {
  .joined-scan-revealing .joined-scan-text,
  .joined-scan-revealing .joined-scan-details,
  .joined-scan-reveal {
    animation: none;
  }
}
</style>
