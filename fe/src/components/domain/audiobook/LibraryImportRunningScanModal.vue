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
<!-- A Scan of this page was refused: the folder is already scanned (started from another tab or
     browser). The modal follows that scan: while it runs, follow it or cancel it and start a new
     one; once it ends, it says how (revealed like Repair's results) and offers what fits. -->
<template>
  <ConfirmModal
    :visible="true"
    :title="title"
    :confirm-label="endedStatus ? 'Start a new scan' : 'Cancel it and start a new scan'"
    :cancel-label="leftLabel"
    :danger="!endedStatus"
    :actions-disabled="reveal.isRevealing.value"
    :separate-close="true"
    size="md"
    data-testid="running-scan-modal"
    @confirm="emit('replace', { cancelRunning: !endedStatus })"
    @cancel="onLeftAnswer"
    @close="onClose"
  >
    <div
      class="running-scan"
      :class="{ 'running-scan-revealing': reveal.isRevealing.value }"
      :style="{
        '--running-scan-reveal-hold': `${resultsReveal.holdMs}ms`,
        '--running-scan-reveal-fade': `${resultsReveal.fadeMs}ms`,
      }"
      :aria-busy="reveal.isRevealing.value"
    >
      <p class="running-scan-text">{{ text }}</p>
      <dl class="running-scan-details">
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
        class="running-scan-reveal"
        :class="endedStatus === 'done' ? 'running-scan-reveal-done' : 'running-scan-reveal-other'"
        role="status"
        data-testid="running-scan-reveal"
      >
        <PhCheckCircle v-if="endedStatus === 'done'" :size="20" weight="fill" />
        <PhWarningCircle v-else :size="20" weight="fill" />
        {{ revealText }}
      </p>
    </div>
  </ConfirmModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { PhCheckCircle, PhWarningCircle } from '@phosphor-icons/vue'
import { ConfirmModal } from '@/components/feedback'
import { useResultsReveal } from '@/composables/useResultsReveal'
import { followUnmatchedScanJob, type UnmatchedScanJobOutcome } from '@/services/unmatchedScanJob'
import { resultsReveal } from '@/utils/resultsReveal'
import { describeScanFailure } from '@/utils/libraryImportScanFailure'
import type { RunningScanConflict } from '@/stores/libraryImport'

const props = defineProps<{
  conflict: RunningScanConflict
  folderName: string
  folderPath: string
}>()

const emit = defineEmits<{
  // The scan is the page's from now on: followed, or its results shown
  (event: 'follow'): void
  // A new scan of the folder starts, the scan running canceled first if it still runs
  (event: 'replace', choice: { cancelRunning: boolean }): void
  // Not used: the folder keeps what it showed (the scan failed, was canceled or is gone)
  (event: 'dismiss'): void
}>()

// The server's statuses of the scan running, as the page says them
const RUNNING_STATUS_LABELS: Record<string, string> = {
  Queued: 'Waiting',
  Processing: 'Running',
}

// Gone: the server no longer knows it (a newer scan of the folder replaced it, or it expired)
type EndedStatus = 'done' | 'failed' | 'canceled' | 'gone'

const ENDED_STATUS_LABELS: Record<EndedStatus, string> = {
  done: 'Done',
  failed: 'Failed',
  canceled: 'Canceled',
  gone: 'Gone',
}

const ENDED_TITLES: Record<EndedStatus, string> = {
  done: 'This scan is done',
  failed: 'This scan failed',
  canceled: 'This scan was canceled',
  gone: 'This scan is no longer available',
}

// The follower's reason for a scan the server no longer knows
const SCAN_LOST_REASON = 'scan-lost'

const RUNNING_TEXT =
  'It may have been started from another tab or browser. Follow it here, or cancel it (there too) and start a new scan.'
const DONE_TEXT =
  'Use its results, or start a new scan of the folder: its results will then be stale.'
const CANCELED_TEXT = 'It was canceled, maybe from another tab. Start a new scan of the folder?'
const GONE_TEXT =
  'It was replaced by a newer scan of the folder, or expired. Start a new scan of the folder?'

const reveal = useResultsReveal()
const scanOutcome = ref<UnmatchedScanJobOutcome | null>(null)

const endedStatus = computed<EndedStatus | null>(() => {
  const outcome = scanOutcome.value
  if (!outcome) return null
  if (outcome.kind === 'completed') return 'done'
  if (outcome.kind === 'canceled') return 'canceled'
  return outcome.reason === SCAN_LOST_REASON ? 'gone' : 'failed'
})

// It ended while the modal was open: how is revealed, as Repair reveals its results
const stopFollowing = followUnmatchedScanJob(props.conflict.jobExternalId, (outcome) => {
  scanOutcome.value = outcome
  reveal.start()
})
onBeforeUnmount(stopFollowing)

const title = computed(() =>
  endedStatus.value ? ENDED_TITLES[endedStatus.value] : 'A scan of this folder is already running',
)

const text = computed(() => {
  const outcome = scanOutcome.value
  switch (endedStatus.value) {
    case null:
      return RUNNING_TEXT
    case 'done':
      return DONE_TEXT
    case 'canceled':
      return CANCELED_TEXT
    case 'gone':
      return GONE_TEXT
    default: {
      const failure =
        outcome?.kind === 'failed'
          ? describeScanFailure({ error: outcome.error, errorReason: outcome.reason })
          : describeScanFailure({ error: null, errorReason: null })
      return `${failure.reason}. ${failure.description}`
    }
  }
})

// Its left answer: follow it while it runs, use its results once done, else close
const leftLabel = computed(() => {
  if (!endedStatus.value) return 'Follow this scan'
  return endedStatus.value === 'done' ? 'Use its results' : 'Cancel'
})

// Running or done, the scan can be used: so it is when the answer is the left one or a close
function onLeftAnswer() {
  if (!endedStatus.value || endedStatus.value === 'done') emit('follow')
  else emit('dismiss')
}
const onClose = onLeftAnswer

const statusLabel = computed(() =>
  endedStatus.value
    ? ENDED_STATUS_LABELS[endedStatus.value]
    : (RUNNING_STATUS_LABELS[props.conflict.status] ?? props.conflict.status),
)

const startedClock = computed(() =>
  new Date(props.conflict.enqueuedAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  }),
)

const revealText = computed(() => {
  const outcome = scanOutcome.value
  if (outcome?.kind !== 'completed')
    return `Scan ${ENDED_STATUS_LABELS[endedStatus.value!].toLowerCase()}`
  const itemCount = outcome.response.items?.length ?? 0
  return `Scan done: ${itemCount} unmatched ${itemCount === 1 ? 'book' : 'books'}`
})
</script>

<style scoped>
.running-scan {
  position: relative;
}

.running-scan-text {
  margin: 0 0 0.75rem;
}

.running-scan-details {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.35rem 1rem;
  margin: 0;
}

.running-scan-details dt {
  color: #888;
}

.running-scan-details dd {
  margin: 0;
  overflow-wrap: anywhere;
}

/* Repair's reveal: the new content comes out of grey while the line saying how it ended stays
   readable, then fades out; nothing can be clicked meanwhile (styles/base/animations.css) */
.running-scan-revealing .running-scan-text,
.running-scan-revealing .running-scan-details {
  animation: results-unveil var(--running-scan-reveal-fade) ease-out var(--running-scan-reveal-hold)
    both;
}

.running-scan-reveal {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  margin: 0;
  font-weight: 600;
  animation: results-fade var(--running-scan-reveal-fade) ease-in var(--running-scan-reveal-hold)
    both;
}

.running-scan-reveal-done {
  color: var(--status-success);
}

.running-scan-reveal-other {
  color: var(--status-warning);
}

@media (prefers-reduced-motion: reduce) {
  .running-scan-revealing .running-scan-text,
  .running-scan-revealing .running-scan-details,
  .running-scan-reveal {
    animation: none;
  }
}
</style>
