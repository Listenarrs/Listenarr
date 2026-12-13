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
  <!-- The session's background jobs (Library Import scans and library moves, for now): in
       progress, finished, then stale, under the same columns -->
  <ListPage
    v-model:filter="filterText"
    class="jobs-view"
    title="Jobs"
    :icon="PhGear"
    filter-placeholder="Filter jobs..."
    filter-label="Filter jobs"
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

    <DataGrid
      v-if="jobGroups.length > 0"
      :columns="columns"
      :sections="jobSections"
      :row-key="(jobEntry: JobEntry) => jobEntry.id"
      :row-memo="jobRowMemo"
      class-prefix="jobs"
      min-width="70rem"
      :row-class="
        (jobEntry: JobEntry) => [
          `jobs-row--${jobEntry.status}`,
          { 'jobs-row--stale': jobEntry.stale },
        ]
      "
      :row-attrs="
        (jobEntry: JobEntry) => ({ 'data-testid': 'job-row', 'data-job-id': jobEntry.id })
      "
    >
      <template #cell-action="{ row: jobEntry }">
        <!-- The title is on a wrapper: a disabled button shows no tooltip in every browser -->
        <span
          v-if="jobEntry.action"
          class="job-action-wrap"
          :title="jobEntry.action.disabledReason ?? jobEntry.action.label"
        >
          <button
            type="button"
            class="btn btn-secondary btn-sm job-action-btn"
            data-testid="job-action"
            :disabled="!jobEntry.action.to"
            @click="jobEntry.action.to && router.push(jobEntry.action.to)"
          >
            <PhArrowSquareOut v-if="jobEntry.action.kind === 'results'" />
            <PhEye v-else />
            <span>{{ jobEntry.action.label }}</span>
          </button>
        </span>
      </template>
      <template #cell-title="{ row: jobEntry }">
        <div class="title-cell">
          <RouterLink
            v-if="jobEntry.to"
            :to="jobEntry.to"
            class="title-link"
            :title="jobEntry.title"
            :aria-label="titleWithTag(jobEntry.title, jobOriginLabel(jobEntry))"
            >{{ jobEntry.title }}</RouterLink
          >
          <span v-else class="title-text" :title="jobEntry.title">{{ jobEntry.title }}</span>
          <JobOriginTag v-if="jobOriginLabel(jobEntry)" :label="jobOriginLabel(jobEntry)!" />
        </div>
      </template>
      <template #cell-progress="{ row: jobEntry }">
        <div v-if="jobEntry.active" class="progress-cell">
          <ProgressBar
            v-if="jobEntry.progress != null"
            :value="jobEntry.progress"
            variant="activity"
            height="small"
            :show-size="false"
            :animating="true"
          />
          <PhSpinner v-else class="ph-spin job-spinner" />
        </div>
        <span v-else class="muted">-</span>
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
      <template #cell-phase="{ row: jobEntry }">
        <JobPhaseTag :job="jobEntry" />
      </template>
      <template #cell-status="{ row: jobEntry }">
        <GridStatusBadge :status="jobEntry.status" :label="STATUS_LABELS[jobEntry.status]" />
      </template>
      <template #cell-actions="{ row: jobEntry }">
        <!-- The title is on a wrapper: a disabled button shows no tooltip in every browser -->
        <span
          v-if="jobEntry.cancelable"
          class="job-dismiss-wrap"
          :title="jobEntry.cancelBlockedReason ?? 'Cancel'"
        >
          <button
            class="btn-icon btn-danger-icon"
            :aria-label="`Cancel ${titleWithTag(jobEntry.title, jobOriginLabel(jobEntry))}`"
            :disabled="!!jobEntry.cancelBlockedReason"
            data-testid="job-cancel"
            @click="requestCancel(jobEntry)"
          >
            <PhStop />
          </button>
        </span>
        <span
          v-else-if="jobEntry.stale"
          class="job-dismiss-wrap"
          :title="jobEntry.clearBlockedReason ?? 'Dismiss'"
        >
          <button
            class="btn-icon btn-danger-icon"
            :aria-label="`Dismiss ${titleWithTag(jobEntry.title, jobOriginLabel(jobEntry))}`"
            :disabled="!!jobEntry.clearBlockedReason"
            data-testid="job-dismiss"
            @click="jobsStore.dismiss(jobEntry.id)"
          >
            <PhX />
          </button>
        </span>
      </template>
    </DataGrid>

    <EmptyState
      v-else
      :title="filterText ? 'No matching jobs' : 'No jobs'"
      :message="
        filterText
          ? 'No job matches this filter.'
          : 'Library Import scans and library moves of this session show here while they run and after they end.'
      "
    >
      <template #icon><PhGear :size="48" /></template>
    </EmptyState>

    <LibraryImportCancelJoinedModal
      v-if="cancelAsked"
      @confirm="confirmCancel"
      @close="cancelAsked = null"
    />
  </ListPage>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import {
  PhArrowSquareOut,
  PhBroom,
  PhEye,
  PhGear,
  PhSpinner,
  PhStop,
  PhX,
} from '@phosphor-icons/vue'
import { EmptyState, ProgressBar } from '@/components/base'
import { useJobsStore, type JobEntry, type JobStatus } from '@/stores/jobs'
import {
  formatJobTime,
  groupJobsByPhase,
  jobDuration,
  jobOriginLabel,
  JOBS_MENU_READ_STORAGE_KEY,
  titleWithTag,
  toMenuSections,
} from '@/utils/jobDisplay'
import { useMenuReadState } from '@/composables/useMenuReadState'
import JobPhaseTag from '@/components/ui/JobPhaseTag.vue'
import JobOriginTag from '@/components/ui/JobOriginTag.vue'
import ListPage from '@/components/ui/list-page/ListPage.vue'
import DataGrid, { type DataGridColumn } from '@/components/ui/list-page/DataGrid.vue'
import GridStatusBadge from '@/components/ui/list-page/GridStatusBadge.vue'
import LibraryImportCancelJoinedModal from '@/components/domain/audiobook/LibraryImportCancelJoinedModal.vue'

// On the mobile card: title and status, description, progress and the cancel or dismiss button,
// the action, duration and phase, then the details
const columns: DataGridColumn[] = [
  // As wide as its button, the same for every row
  { key: 'action', label: 'Action', width: '11.5rem', mobile: { column: '1 / -1', row: 4 } },
  { key: 'title', label: 'Job', width: 'minmax(0, 2.5fr)', mobile: { column: '1', row: 1 } },
  {
    key: 'description',
    label: 'Description',
    width: 'minmax(0, 2fr)',
    block: true,
    title: (jobEntry: JobEntry) => jobEntry.description,
    mobile: { column: '1 / -1', row: 2 },
  },
  {
    key: 'details',
    label: 'Details',
    width: 'minmax(0, 2fr)',
    field: 'message',
    block: true,
    title: (jobEntry: JobEntry) => jobEntry.message,
    mobile: { column: '1 / -1', row: 6 },
  },
  {
    key: 'progress',
    label: 'Progress',
    width: 'minmax(0, 1.5fr)',
    overflow: 'visible',
    mobile: { column: '1', row: 3 },
  },
  { key: 'started', label: 'Started', width: 'minmax(5.5rem, 1fr)', mobile: 'hidden' },
  { key: 'finished', label: 'Finished', width: 'minmax(5.5rem, 1fr)', mobile: 'hidden' },
  {
    key: 'duration',
    label: 'Duration',
    width: 'minmax(5.5rem, 0.8fr)',
    mobile: { column: '1', row: 5 },
  },
  {
    key: 'phase',
    label: 'Phase',
    // Wide enough for "In progress"
    width: '7rem',
    mobile: { column: '2', row: 5, align: 'end' },
  },
  {
    key: 'status',
    label: 'Status',
    width: 'minmax(6.5rem, 1fr)',
    mobile: { column: '2', row: 1, align: 'end' },
  },
  {
    key: 'actions',
    label: '',
    width: '40px',
    align: 'center',
    mobile: { column: '2', row: 3, align: 'end' },
  },
]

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

// What a row shows or acts on: it is drawn again when one of these changes, and not for another
// field. The clock is one of them for a running job only, so the ticks leave the ended rows alone
function jobRowMemo(jobEntry: JobEntry): unknown[] {
  return [
    jobEntry.title,
    jobEntry.description,
    jobEntry.message,
    jobEntry.status,
    jobEntry.active,
    jobEntry.progress,
    jobEntry.startedAt,
    jobEntry.finishedAt,
    jobEntry.to,
    jobEntry.cancelable,
    jobEntry.cancelBlockedReason,
    jobEntry.startedElsewhere,
    jobEntry.origin,
    jobEntry.stale,
    jobEntry.clearBlockedReason,
    jobEntry.action?.kind,
    jobEntry.action?.label,
    jobEntry.action?.to,
    jobEntry.action?.disabledReason,
    jobEntry.active ? now.value : null,
  ]
}

const filteredJobs = computed(() => {
  const needle = filterText.value.trim().toLowerCase()
  if (!needle) return jobsStore.jobs
  return jobsStore.jobs.filter(
    (jobEntry) =>
      jobEntry.title.toLowerCase().includes(needle) ||
      jobEntry.description.toLowerCase().includes(needle) ||
      jobEntry.message.toLowerCase().includes(needle),
  )
})

const jobGroups = computed(() => groupJobsByPhase(filteredJobs.value))
// The grid's sections. Only the duration cell reads the clock, and a slot runs inside DataGrid's
// own render: so the grid (not this page) re-renders every second while a job runs, whether or not
// this computed is stable; its rows are skipped unless their memo keys changed (jobRowMemo). It is a
// computed to keep the sections from being rebuilt when nothing about the jobs changed.
const jobSections = computed(() =>
  jobGroups.value.map((group) => ({ id: group.phase, label: group.label, rows: group.jobs })),
)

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

const STATUS_LABELS: Record<JobStatus, string> = {
  queued: 'Queued',
  waiting: 'Waiting for you',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  canceled: 'Canceled',
}

// The server may have lost a scan's results since (a restart): its job goes stale
onMounted(() => jobsStore.checkScanResults())
</script>

<style scoped>
.job-action-wrap,
.job-dismiss-wrap {
  display: inline-flex;
}

/* One width for every button, and no taller than the row's text */
.job-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  width: 10.5rem;
  padding: 0.15rem 0.5rem;
  font-size: 0.75rem;
  line-height: 1.2;
  white-space: nowrap;
}

.job-action-btn svg {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
}

.job-action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  pointer-events: none;
}

.jobs-view :deep(.jobs-row--stale .col-title),
.jobs-view :deep(.jobs-row--stale .col-description),
.jobs-view :deep(.jobs-row--stale .col-details) {
  opacity: 0.6;
}

.job-spinner {
  width: 18px;
  height: 18px;
  color: #4dabf7;
}

@media (max-width: 768px) {
  .jobs-view :deep(.jobs-row .col-action:empty) {
    display: none;
  }
}
</style>
