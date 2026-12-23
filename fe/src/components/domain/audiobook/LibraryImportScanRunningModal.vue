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
<!-- Scan while a scan runs: one scan at a time, so nothing starts. Says so, and shows that scan as
     it goes; the user can follow it (its folder shown) or close. Once it ended, it says so and
     offers its results (or, without any, its folder, which says how it ended). -->
<template>
  <ConfirmModal
    :visible="true"
    :title="ended ? 'This scan has ended' : 'A scan is already running'"
    :confirm-label="ended ? endedOffer : 'Follow its results'"
    cancel-label="Close"
    size="md"
    :disabled="isRevealing"
    disabled-reason="The scan's results are shown in a moment"
    data-testid="scan-running-modal"
    @confirm="onConfirm"
    @cancel="onCancel"
  >
    <!-- The scan's details wait under the wheel while it runs, its explanation stays readable; when it
         ends, the reveal says how -->
    <ResultsReveal
      backdrop
      :pending="!ended"
      :pending-text="scanningText"
      :revealing="isRevealing"
      :reveal-text="revealLine?.text"
      :reveal-tone="revealLine?.tone"
    >
      <p v-if="ended && hasResults" class="scan-running-text">
        It ended while this was open. Show its results, or close to scan again.
      </p>
      <p v-else-if="ended" class="scan-running-text">
        It ended while this was open, without results. Show its folder to see why, or close to scan
        again.
      </p>
      <p v-else class="scan-running-text">
        One scan runs at a time. Follow this one, or cancel it from its folder to start another.
      </p>
      <dl ref="details" class="scan-running-details results-reveal-target">
        <dt>Folder</dt>
        <dd>{{ folderName }}</dd>
        <dt>Path</dt>
        <dd>{{ folderPath || UNKNOWN_PATH }}</dd>
        <dt>Started</dt>
        <dd>{{ startedClock }}</dd>
        <dt>Status</dt>
        <dd>{{ statusLabel }}</dd>
      </dl>
    </ResultsReveal>
  </ConfirmModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ConfirmModal } from '@/components/feedback'
import ResultsReveal from '@/components/ui/ResultsReveal.vue'
import { useResultsReveal } from '@/composables/useResultsReveal'
import type { LibraryImportScanTask } from '@/stores/libraryImport'
import { formatClockTime } from '@/utils/jobDisplay'
import { type ResultsLine, scanEndReveal, scanningLine } from '@/utils/libraryImportResultsArea'
import { isActiveScanStatus } from '@/utils/libraryImportScanTask'

const props = defineProps<{
  // The scan of the page, kept up to date: it may end while the modal is open
  scanTask: LibraryImportScanTask
  folderName: string
  folderPath: string
}>()

const emit = defineEmits<{
  // Show that scan's folder, where it runs or shows its results
  (event: 'follow'): void
  (event: 'close'): void
}>()

const STATUS_LABELS: Record<LibraryImportScanTask['status'], string> = {
  starting: 'Starting',
  queued: 'Queued',
  running: 'Running',
  canceling: 'Canceling',
  done: 'Done',
  failed: 'Failed',
  canceled: 'Canceled',
  replaced: 'Replaced',
  expired: 'Expired',
}

const statusLabel = computed(() => STATUS_LABELS[props.scanTask.status])

// A folder removed since, its path not kept
const UNKNOWN_PATH = '-'

const ended = computed(() => !isActiveScanStatus(props.scanTask.status))

// Only a scan that finished has results; a failed or canceled one has its folder to show
const hasResults = computed(() => props.scanTask.status === 'done')
const endedOffer = computed(() => (hasResults.value ? 'Show its results' : 'Show the folder'))

// The wheel's line while the scan runs, and the reveal's when it ends while the modal is open (a scan
// that had ended when the modal opened has no reveal). Its buttons wait for the reveal to be over
const scanningText = computed(() => scanningLine(props.scanTask, props.folderName))
const { isRevealing, start: startReveal } = useResultsReveal()
const revealLine = ref<ResultsLine | null>(null)
watch(ended, (isOver) => {
  if (!isOver) return
  revealLine.value = scanEndReveal(props.scanTask, props.folderName)
  if (revealLine.value) startReveal()
})

// The buttons disable for the reveal, and a browser drops the focus of a button that disables: once they
// work again, the focus goes back to the element that had it when the reveal began (Close or confirm), if
// the modal held it then and it is no longer in the modal
const details = ref<HTMLElement | null>(null)
// What the element that had the focus is known by, for the footer may be drawn again meanwhile: a
// stable mark (data-modal-save, data-testid), else its label, and only as a last resort its place among
// the dialog's buttons. A wrapper that says why a button waits stands for the button it wraps.
type HeldFocus = { mark: string | null; label: string; place: number }
let heldFocus: HeldFocus | null = null
const buttonsOf = (dialog: Element) => [...dialog.querySelectorAll<HTMLElement>('button')]
const labelOf = (element: HTMLElement) => (element.textContent ?? '').replace(/\s+/g, ' ').trim()

function heldFocusOf(active: HTMLElement, dialog: Element): HeldFocus {
  const control = active.matches('.disabled-reason')
    ? (active.querySelector<HTMLElement>('button') ?? active)
    : active
  const mark = control.hasAttribute('data-modal-save')
    ? '[data-modal-save]'
    : control.dataset.testid
      ? `[data-testid="${control.dataset.testid}"]`
      : null
  return { mark, label: labelOf(control), place: buttonsOf(dialog).indexOf(control) }
}

function elementHeldBy(held: HeldFocus, dialog: Element): HTMLElement | null {
  if (held.mark) {
    const marked = dialog.querySelector<HTMLElement>(held.mark)
    if (marked) return marked
  }
  const named = buttonsOf(dialog).filter((button) => labelOf(button) === held.label)
  return named.length === 1 ? named[0]! : (buttonsOf(dialog)[held.place] ?? null)
}
const dialogOf = () => details.value?.closest('[role="dialog"]') ?? null
// When the reveal begins, before the page updates: the focus is still where the user had it
watch(
  isRevealing,
  (revealing) => {
    if (!revealing) return
    const active = document.activeElement as HTMLElement | null
    const dialog = dialogOf()
    heldFocus = active && dialog?.contains(active) ? heldFocusOf(active, dialog) : null
  },
  { flush: 'sync' },
)
// When it ends, after the page updated: the buttons are enabled again, so one can take the focus
watch(
  isRevealing,
  (revealing) => {
    const dialog = dialogOf()
    const held = heldFocus
    if (revealing || !held || !dialog || dialog.contains(document.activeElement)) return
    heldFocus = null
    elementHeldBy(held, dialog)?.focus()
  },
  { flush: 'post' },
)

function onConfirm() {
  if (!isRevealing.value) emit('follow')
}

function onCancel() {
  if (!isRevealing.value) emit('close')
}

const startedClock = computed(() => formatClockTime(props.scanTask.startedAt))
</script>

<style scoped>
/* The modal body sets no text colour: the page default is dark on the dark panel */
.scan-running-text {
  margin: 0 0 0.75rem;
  color: #ddd;
}

.scan-running-details {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.35rem 1rem;
  margin: 0;
}

.scan-running-details dt {
  color: #888;
}

.scan-running-details dd {
  margin: 0;
  color: #ddd;
  overflow-wrap: anywhere;
}
</style>
