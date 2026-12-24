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
  <!-- The session's background jobs (Library Import scans, for now): in
       progress, finished, then stale, under the same columns -->
  <ListPage
    v-model:filter="filterText"
    class="jobs-view"
    title="Jobs"
    :icon="PhGear"
    filter-placeholder="Filter jobs..."
    filter-label="Filter jobs"
    :style="revealTimings"
  >
    <template #actions>
      <!-- Every stale job, those the filter hides too; nothing else can be cleared -->
      <button
        class="btn btn-secondary"
        data-testid="jobs-clear-stale"
        :disabled="jobsStore.staleJobIds.length === 0"
        :title="CLEAR_STALE_TOOLTIP"
        :aria-label="CLEAR_STALE_LABEL"
        @click="jobsStore.clearStaleJobs()"
      >
        <PhBroom /> Clear stale
      </button>
    </template>

    <!-- One frame of one height: the scrolling table, and under it a footer that is always in view -->
    <div class="jobs-frame" data-testid="jobs-frame">
      <!-- One region for the page, saying what the rows' lines say: a region in each row would be a
           hundred of them in the page -->
      <JobChangeAnnouncer :text="announcement" />
      <DataGrid
        v-if="jobSections.length > 0"
        :columns="columns"
        :sections="shownSections"
        :row-key="(jobEntry: JobEntry) => jobEntry.id"
        :row-memo="jobRowMemo"
        class-prefix="jobs"
        label="Jobs"
        data-testid="jobs-table"
        min-width="70rem"
        :row-class="
          (jobEntry: JobEntry) => [
            `jobs-row--${jobEntry.status}`,
            {
              'jobs-row--stale': jobEntry.stale,
              'jobs-row--revealing': !!lineOf(jobEntry.id),
              'jobs-row--entering': isEntering(jobEntry),
              'jobs-row--leaving': isLeaving(jobEntry),
            },
          ]
        "
        :row-attrs="rowAttrs"
        row-footer-decorative
      >
        <template #cell-action="{ row: jobEntry }">
          <!-- The reason is on a wrapper: a disabled button shows no tooltip in every browser, and
               takes no focus -->
          <DisabledReason
            v-if="jobEntry.action"
            class="job-action-wrap"
            :reason="jobEntry.action.disabledReason"
            :title="jobEntry.action.label"
            :action-name="`${jobEntry.action.label} ${jobEntry.title}`"
          >
            <button
              type="button"
              class="job-action-btn"
              data-testid="job-action"
              :aria-label="`${jobEntry.action.label} ${jobEntry.title}`"
              :disabled="!jobEntry.action.to"
              @click="jobEntry.action.to && router.push(jobEntry.action.to)"
            >
              <PhArrowSquareOut v-if="jobEntry.action.kind === 'results'" />
              <PhEye v-else />
            </button>
          </DisabledReason>
        </template>
        <template #cell-title="{ row: jobEntry }">
          <div class="title-cell">
            <JobStateText :job="jobEntry" />
            <RouterLink
              v-if="jobEntry.to"
              :to="jobEntry.to"
              class="title-link"
              :title="jobEntry.title"
              >{{ jobEntry.title }}</RouterLink
            >
            <span v-else class="title-text" :title="jobEntry.title">{{ jobEntry.title }}</span>
          </div>
        </template>
        <template #cell-source="{ row: jobEntry }">
          <JobOriginTag :label="jobSourceLabel(jobEntry)" />
        </template>
        <template #cell-started="{ row: jobEntry }">
          <span v-if="jobEntry.startedAt">{{ formatJobTime(jobEntry.startedAt) }}</span>
          <span v-else class="muted">-</span>
        </template>
        <template #cell-finished="{ row: jobEntry }">
          <span v-if="jobEntry.finishedAt">{{ formatJobTime(jobEntry.finishedAt) }}</span>
          <span v-else class="muted">-</span>
        </template>
        <template #cell-duration="{ row: jobEntry }">
          <span v-if="duration(jobEntry) !== null">{{ duration(jobEntry) }}</span>
          <span v-else class="muted">-</span>
        </template>
        <template #cell-actions="{ row: jobEntry }">
          <DisabledReason
            v-if="jobEntry.cancelable"
            class="job-dismiss-wrap"
            :reason="jobEntry.cancelBlockedReason"
            title="Cancel"
            :action-name="`Cancel ${jobEntry.title}`"
          >
            <button
              class="btn-icon btn-danger-icon"
              :aria-label="`Cancel ${jobEntry.title}`"
              :disabled="!!jobEntry.cancelBlockedReason"
              data-testid="job-cancel"
              @click="requestCancel(jobEntry)"
            >
              <PhStop />
            </button>
          </DisabledReason>
          <DisabledReason
            v-else-if="jobEntry.stale"
            class="job-dismiss-wrap"
            :reason="jobEntry.clearBlockedReason"
            title="Dismiss"
            :action-name="`Dismiss ${jobEntry.title}`"
          >
            <button
              class="btn-icon btn-danger-icon"
              :aria-label="`Dismiss ${jobEntry.title}`"
              :disabled="!!jobEntry.clearBlockedReason"
              data-testid="job-dismiss"
              @click="jobsStore.dismiss(jobEntry.id)"
            >
              <PhX />
            </button>
          </DisabledReason>
        </template>
        <template #row-footer="{ row: jobEntry }">
          <!-- The state bar along the bottom of the line -->
          <div class="jobs-row-bar"><JobBar :job="jobEntry" /></div>
          <!-- The job just changed state in front of the user: the row greys under what happened -->
          <div v-if="lineOf(jobEntry.id)" class="jobs-row-reveal">
            <JobChangeLine :text="lineOf(jobEntry.id)!" />
          </div>
        </template>
      </DataGrid>

      <!-- The same box as the table, so the page does not change size when the jobs come and go -->
      <div v-else class="jobs-grid-container" data-testid="jobs-table">
        <EmptyState
          :title="filterText ? 'No matching jobs' : 'No jobs'"
          :message="
            filterText
              ? 'No job matches this filter.'
              : 'Library Import scans of this session show here while they run and after they end.'
          "
        >
          <template #icon><PhGear :size="48" /></template>
        </EmptyState>
      </div>

      <footer class="jobs-footer" data-testid="jobs-footer">
        <span class="jobs-count" data-testid="jobs-count">{{ countLabel }}</span>
        <JobLegend />
      </footer>
    </div>

    <LibraryImportCancelJoinedModal
      v-if="cancelAsked"
      @confirm="confirmCancel"
      @close="cancelAsked = null"
    />
  </ListPage>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRouter, type RouteLocationRaw } from 'vue-router'
import { PhArrowSquareOut, PhBroom, PhEye, PhGear, PhStop, PhX } from '@phosphor-icons/vue'
import { EmptyState } from '@/components/base'
import { useJobsStore, type JobEntry } from '@/stores/jobs'
import {
  formatJobTime,
  groupJobsByPhase,
  jobDuration,
  jobSearchText,
  jobSourceLabel,
  JOBS_MENU_READ_STORAGE_KEY,
  toMenuSections,
} from '@/utils/jobDisplay'
import { useMenuReadState } from '@/composables/useMenuReadState'
import { useJobChangeReveal } from '@/composables/useJobChangeReveal'
import { useJobRowSlots } from '@/composables/useJobRowSlots'
import { jobRowSlot } from '@/utils/jobRowSlot'
import { resultsReveal } from '@/utils/resultsReveal'
import { SCAN_JOB_STALE_HISTORY_KEPT } from '@/utils/libraryImportScanTask'
import JobBar from '@/components/ui/JobBar.vue'
import JobChangeAnnouncer from '@/components/ui/JobChangeAnnouncer.vue'
import JobChangeLine from '@/components/ui/JobChangeLine.vue'
import DisabledReason from '@/components/ui/DisabledReason.vue'
import JobStateText from '@/components/ui/JobStateText.vue'
import JobLegend from '@/components/ui/JobLegend.vue'
import JobOriginTag from '@/components/ui/JobOriginTag.vue'
import ListPage from '@/components/ui/list-page/ListPage.vue'
import './jobsTable.css'
import { jobColumns as columns } from './jobsColumns'
import DataGrid from '@/components/ui/list-page/DataGrid.vue'
import LibraryImportCancelJoinedModal from '@/components/domain/audiobook/LibraryImportCancelJoinedModal.vue'

// On the mobile card: title and the cancel or dismiss button, description, the action, duration and
// source, then the details; the state bar runs along the bottom of the card
const jobsStore = useJobsStore()

// A scan another browser started: its cancel stops it there too, so the user confirms first
const cancelAsked = ref<JobEntry | null>(null)

function requestCancel(jobEntry: JobEntry) {
  if (jobEntry.startedElsewhere) {
    cancelAsked.value = jobEntry
    return
  }
  void jobsStore.cancel(jobEntry.id)
}

// The scan ended meanwhile: nothing left to cancel
watch(
  () => jobsStore.jobs,
  (jobs) => {
    const askedJob = cancelAsked.value
    if (askedJob && !jobs.some((jobEntry) => jobEntry.id === askedJob.id && jobEntry.cancelable))
      cancelAsked.value = null
  },
)

function confirmCancel() {
  const canceledJob = cancelAsked.value
  cancelAsked.value = null
  if (canceledJob) void jobsStore.cancel(canceledJob.id)
}

const router = useRouter()
const filterText = ref('')

// The clock running jobs' durations count against: ticks every second while a job runs
const now = ref(Date.now())
// Running jobs' durations count in seconds
const CLOCK_TICK_MS = 1000
let clock: ReturnType<typeof setInterval> | null = null
watch(
  () => jobsStore.jobs.some((jobEntry) => jobEntry.active),
  (anyActive) => {
    if (anyActive && !clock) {
      now.value = Date.now()
      clock = setInterval(() => (now.value = Date.now()), CLOCK_TICK_MS)
    } else if (!anyActive && clock) {
      clearInterval(clock)
      clock = null
    }
  },
  { immediate: true },
)
onUnmounted(() => {
  if (clock) clearInterval(clock)
})

function duration(jobEntry: JobEntry): string | null {
  return jobDuration(jobEntry, now.value)
}

// A link compared by what it leads to: the jobs store builds every job's links again whenever any job
// changes, so comparing the objects would draw every row again
function linkKey(to: RouteLocationRaw | undefined): string | null {
  return to === undefined ? null : JSON.stringify(to)
}

// What a row shows or acts on: it is drawn again when one of these changes, and not for another
// field. The clock is one of them for a running job only, so the ticks leave the ended rows alone
function jobRowMemo(jobEntry: JobEntry): unknown[] {
  return [
    jobEntry.title,
    jobEntry.description,
    jobEntry.message,
    jobEntry.status,
    jobEntry.active,
    jobEntry.startedAt,
    jobEntry.finishedAt,
    linkKey(jobEntry.to),
    jobEntry.cancelable,
    jobEntry.cancelBlockedReason,
    jobEntry.startedElsewhere,
    jobEntry.origin,
    jobEntry.stale,
    jobEntry.clearBlockedReason,
    jobEntry.action?.kind,
    jobEntry.action?.label,
    linkKey(jobEntry.action?.to),
    jobEntry.action?.disabledReason,
    jobEntry.active ? now.value : null,
    lineOf(jobEntry.id),
    isEntering(jobEntry),
    isLeaving(jobEntry),
  ]
}

// A job changing state while the user looks at the page (a visible tab) is revealed on its row
const isTabVisible = () => typeof document === 'undefined' || !document.hidden
const { lineOf } = useJobChangeReveal(() => jobsStore.jobs, isTabVisible, {
  slots: true,
  isSynced: () => jobsStore.synced,
})
// What the rows' lines say, for the screen readers' region
const announcement = computed(() =>
  jobsStore.jobs
    .map((jobEntry) => lineOf(jobEntry.id))
    .filter((line): line is string => !!line)
    // A line may end with its own full stop: one between lines, none doubled
    .map((line) => line.replace(/[.\s]+$/, ''))
    .join('. '),
)
// The reveal's timings, for the row's CSS: the shared ones
const revealTimings = computed(() => ({
  '--results-reveal-hold': `${resultsReveal.holdMs}ms`,
  '--results-reveal-fade': `${resultsReveal.fadeMs}ms`,
  '--jobs-slot-ms': `${jobRowSlot.ms}ms`,
}))

// A row closing its room is the job's old self, with no part in what the page does: out of reach
// of the keyboard and of assistive technology while it closes
function rowAttrs(jobEntry: JobEntry): Record<string, string | undefined> {
  return isLeaving(jobEntry)
    ? { 'data-testid': 'job-row-leaving', inert: '', 'aria-hidden': 'true' }
    : { 'data-testid': 'job-row', 'data-job-id': jobEntry.id }
}

const filteredJobs = computed(() => {
  const needle = filterText.value.trim().toLowerCase()
  if (!needle) return jobsStore.jobs
  return jobsStore.jobs.filter((jobEntry) => jobSearchText(jobEntry, now.value).includes(needle))
})

const jobGroups = computed(() => groupJobsByPhase(filteredJobs.value))
// The grid's sections, with the rooms opening and closing in them. Only the duration cell reads the
// clock, and a slot runs inside DataGrid's own render: so the grid (not this page) re-renders every
// second while a job runs; its rows are skipped unless their memo keys changed (jobRowMemo).
// Filtering the list is not the jobs changing: it opens and closes no room.
let isFiltering = false
watch(
  filterText,
  () => {
    isFiltering = true
    void nextTick(() => (isFiltering = false))
  },
  { flush: 'sync' },
)
const {
  sections: jobSections,
  isEntering,
  isLeaving,
} = useJobRowSlots(
  () => jobGroups.value,
  () => !isFiltering && isTabVisible(),
  () => jobsStore.synced,
)

// The Stale section is trimmed to the most recent ones: at the limit, its title says the oldest go
const STALE_FULL_NOTE = 'maximum history reached, the oldest are erased'
const shownSections = computed(() =>
  jobSections.value.map((section) =>
    section.id === 'stale' && section.count! >= SCAN_JOB_STALE_HISTORY_KEPT
      ? { ...section, note: STALE_FULL_NOTE }
      : section,
  ),
)

// How many jobs the list shows, of how many there are when the filter hides some
const countLabel = computed(() => {
  const total = jobsStore.jobs.length
  const shown = filteredJobs.value.length
  const jobsWord = total === 1 ? 'job' : 'jobs'
  return shown === total ? `${total} ${jobsWord}` : `${shown} of ${total} jobs`
})

// Its accessible name holds its visible text (voice control); the tooltip says the filter is ignored
const CLEAR_STALE_LABEL = 'Clear stale jobs'
const CLEAR_STALE_TOOLTIP = 'Clear all stale jobs, those the filter hides too'

// Seen here, the cog's jobs are read, those arriving while the page is open too
const cogReadState = useMenuReadState(JOBS_MENU_READ_STORAGE_KEY)
const cogItems = computed(() =>
  toMenuSections(jobsStore.notificationJobs).flatMap((section) => section.items),
)
watch(
  () => cogReadState.shownReadKeys(cogItems.value),
  () => cogReadState.markRead(cogItems.value),
  { immediate: true },
)
</script>

<style scoped>
.job-action-wrap,
.job-dismiss-wrap {
  display: inline-flex;
}

/* A compact icon button, the box of the row's Cancel and Dismiss buttons (dataGrid.css's
   .btn-danger-icon: 16px icon, 0.35rem around it) with a neutral hover, not the danger red */
.job-action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.35rem;
  border: none;
  border-radius: 4px;
  background: none;
  color: #868e96;
  cursor: pointer;
  transition: all 0.2s;
}

.job-action-btn:hover:not(:disabled) {
  background: rgba(77, 171, 247, 0.15);
  color: #4dabf7;
}

.job-action-btn svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}

.job-action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}
</style>
