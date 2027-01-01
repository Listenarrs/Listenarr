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
      :aria-controls="open ? 'library-import-scan-history' : undefined"
      @click="open = !open"
    >
      {{ open ? 'Hide' : 'Show' }} scan history (last {{ SCAN_HISTORY_SHOWN }})
      <PhCaretUp v-if="open" :size="14" data-testid="scan-history-arrow-up" />
      <PhCaretDown v-else :size="14" data-testid="scan-history-arrow-down" />
    </button>

    <div v-if="open" id="library-import-scan-history" class="scan-history-list">
      <p v-if="shown.length === 0" class="scan-history-empty" data-testid="scan-history-empty">
        No scans yet
      </p>
      <ul v-else>
        <li
          v-for="historyScanTask in shown"
          :key="historyScanTask.jobExternalId"
          class="scan-history-item"
          data-testid="scan-history-item"
        >
          <!-- The phase of its job, as the Jobs page shows it -->
          <JobPhaseTag
            v-if="jobOf(historyScanTask)"
            :job="jobOf(historyScanTask)!"
            class="scan-history-phase"
          />
          <div class="scan-history-text">
            <!-- A scan with something to show leads to its folder, like its job's action;
                 otherwise the line says why it does not -->
            <p>
              <!-- One wrapper whether or not the line leads somewhere: the element stays when the
                   reason goes, and the focus on it moves on to the link -->
              <DisabledReason
                :reason="jobOf(historyScanTask)?.action?.disabledReason"
                :action-name="`${folderName(historyScanTask)}, ${resultOf(historyScanTask)}`"
              >
                <button
                  v-if="
                    jobOf(historyScanTask)?.action?.to &&
                    !jobOf(historyScanTask)?.action?.disabledReason
                  "
                  type="button"
                  class="scan-history-link"
                  data-testid="scan-history-link"
                  :aria-label="linkName(historyScanTask)"
                  @click="router.push(jobOf(historyScanTask)!.action!.to!)"
                >
                  <strong>{{ folderName(historyScanTask) }}</strong>
                  <span class="scan-history-result">{{ resultOf(historyScanTask) }}</span>
                </button>
                <template v-else>
                  <strong>{{ folderName(historyScanTask) }}</strong>
                  <span class="scan-history-result">{{ resultOf(historyScanTask) }}</span>
                </template>
              </DisabledReason>
              <span class="scan-history-time">{{ timeOf(historyScanTask) }}</span>
              <JobOriginTag
                v-if="originOf(historyScanTask)"
                :label="originOf(historyScanTask)!"
                class="scan-history-origin"
              />
            </p>
            <p
              v-if="historyScanTask.resolvedAutomatically"
              class="scan-history-settled"
              data-testid="scan-history-settled"
            >
              {{ settledDetails(historyScanTask.resolvedAutomatically) }}
            </p>
            <p
              v-if="historyScanTask.status === 'failed'"
              class="scan-history-error"
              data-testid="scan-history-error"
            >
              {{ describeScanFailure(historyScanTask).description }}
            </p>
          </div>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { formatClockTime, jobOriginLabel, titleWithTag } from '@/utils/jobDisplay'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { PhCaretDown, PhCaretUp } from '@phosphor-icons/vue'
import { SCAN_HISTORY_SHOWN, type LibraryImportScanTask } from '@/stores/libraryImport'
import { libraryImportScanJobEntryId, type JobEntry } from '@/stores/jobs'
import DisabledReason from '@/components/ui/DisabledReason.vue'
import JobPhaseTag from '@/components/ui/JobPhaseTag.vue'
import JobOriginTag from '@/components/ui/JobOriginTag.vue'
import {
  describeScanFailure,
  SCAN_CANCELED_ELSEWHERE,
  SCAN_CANCELED_OTHER_TAB,
} from '@/utils/libraryImportScanFailure'
import { isActiveScanStatus, waitingForStopNotice } from '@/utils/libraryImportScanTask'
import { settledDetails } from '@/utils/libraryImportScanNotices'

const props = defineProps<{
  // Newest first
  scans: LibraryImportScanTask[]
  folderName: (historyScanTask: LibraryImportScanTask) => string
  // The job of each scan (named by its job external id), from the jobs store: its phase and where it leads
  jobs: JobEntry[]
}>()

const router = useRouter()

const jobsById = computed(() => new Map(props.jobs.map((jobEntry) => [jobEntry.id, jobEntry])))

function jobOf(historyScanTask: LibraryImportScanTask): JobEntry | undefined {
  return jobsById.value.get(libraryImportScanJobEntryId(historyScanTask.jobExternalId))
}

function originOf(historyScanTask: LibraryImportScanTask): string | null {
  const job = jobOf(historyScanTask)
  return job ? jobOriginLabel(job) : null
}

// The tag follows the link, so its name carries the origin; with no tag the visible text is the name
function linkName(historyScanTask: LibraryImportScanTask): string | undefined {
  const origin = originOf(historyScanTask)
  return origin
    ? titleWithTag(`${props.folderName(historyScanTask)} ${resultOf(historyScanTask)}`, origin)
    : undefined
}

const open = ref(false)
const shown = computed(() => props.scans.slice(0, SCAN_HISTORY_SHOWN))

function isActive(historyScanTask: LibraryImportScanTask): boolean {
  return isActiveScanStatus(historyScanTask.status)
}

// What became of the scan the server no longer holds: said in its own words, not as a cancel
const GONE_RESULTS: Partial<Record<LibraryImportScanTask['status'], string>> = {
  replaced: 'Replaced by a newer scan',
  expired: 'Results expired',
}

const FROM_ANOTHER_BROWSER = 'from another browser'

// The scan that replaced it was only seen here: another browser started it
function replacedFromElsewhere(historyScanTask: LibraryImportScanTask): boolean {
  return props.scans.some(
    (other) => other.jobExternalId === historyScanTask.replacedBy && other.startedElsewhere,
  )
}

function resultOf(historyScanTask: LibraryImportScanTask): string {
  if (historyScanTask.status === 'canceling') return 'Canceling…'
  if (historyScanTask.waitingForStop)
    return waitingForStopNotice(historyScanTask.waitingForStop.endedAs)
  if (historyScanTask.waitingForUser) return 'Waiting for you'
  if (isActive(historyScanTask)) return 'Scanning…'
  if (historyScanTask.status === 'done')
    return historyScanTask.itemCount === 1
      ? '1 unmatched book'
      : `${historyScanTask.itemCount ?? 0} unmatched books`
  if (historyScanTask.status === 'failed')
    return `Failed: ${describeScanFailure(historyScanTask).reason}`
  if (historyScanTask.status === 'replaced' && replacedFromElsewhere(historyScanTask))
    return `${GONE_RESULTS.replaced} ${FROM_ANOTHER_BROWSER}`
  const gone = GONE_RESULTS[historyScanTask.status]
  if (gone) return gone
  if (historyScanTask.errorReason === SCAN_CANCELED_ELSEWHERE)
    return 'Canceled from another browser'
  return historyScanTask.errorReason === SCAN_CANCELED_OTHER_TAB
    ? 'Canceled from another tab'
    : 'Canceled'
}

function timeOf(historyScanTask: LibraryImportScanTask): string {
  return isActive(historyScanTask) || !historyScanTask.finishedAt
    ? `started at ${formatClockTime(historyScanTask.startedAt)}`
    : `at ${formatClockTime(historyScanTask.finishedAt)}`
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

.scan-history-phase {
  flex-shrink: 0;
  min-width: 5.5rem;
  text-align: center;
}

.scan-history-link {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.scan-history-link:hover strong,
.scan-history-link:focus-visible strong {
  color: #74c0fc;
  text-decoration: underline;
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

.scan-history-origin {
  margin-left: 0.4rem;
}

.scan-history-time {
  margin-left: 0.4rem;
  /* The readable grey of the line under it: #777 on the dark panel is too faint */
  color: #9aa3b2;
  font-size: 0.8rem;
}

.scan-history-text .scan-history-settled {
  margin-top: 0.2rem;
  color: #9aa3b2;
  font-size: 0.8rem;
}

.scan-history-text .scan-history-error {
  margin-top: 0.2rem;
  color: #ef4444;
  font-size: 0.8rem;
}
</style>
