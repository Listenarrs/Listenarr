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
<!-- The red message at the top of the screen when the tab could not sync the jobs with the server and
     stopped trying. Sync now starts a new series of tries; while it runs the button is disabled and the
     tries are counted, with a bar running down to the next one -->
<template>
  <div
    v-if="status.outOfSync"
    ref="root"
    class="job-events-sync-banner"
    :style="{ minHeight: `${SYNC_BANNER_MIN_HEIGHT_PX}px` }"
  >
    <!-- The alert is the message alone: it does not change from try to try, so it is read once -->
    <span class="job-events-sync-text" role="alert">
      Couldn't sync jobs with the server. What you see may be out of date. Reload the page (F5) if
      this continues.
    </span>
    <!-- In the banner from the moment it shows, its text changing from try to try: a region that
         appears with its text is often not read, so it stays in the page when empty (hidden by its
         style, not removed) -->
    <span class="job-events-sync-progress" role="status" data-testid="sync-progress">
      <template v-if="status.trying"
        >Trying again ({{ status.trying.attempt }} of {{ status.trying.of }})…</template
      >
    </span>
    <span
      v-if="status.trying?.nextTryAt != null"
      class="job-events-sync-next-try"
      data-testid="sync-next-try"
      :style="{ animationDuration: `${Math.max(0, status.trying.nextTryAt - now)}ms` }"
    ></span>
    <button
      type="button"
      class="job-events-sync-button"
      :aria-disabled="!!status.trying"
      @click="onSyncNow"
    >
      Sync now
    </button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { SYNC_BANNER_MIN_HEIGHT_PX } from '@/components/ui/jobEventsSyncBannerLayout'
import type { SyncStatus } from '@/services/jobEvents/jobEventState'

const props = defineProps<{
  status: SyncStatus
  // The clock the countdown runs from (ms since the epoch)
  now: number
}>()

// The banner's height, 0 while it is not shown: its text wraps on a narrow screen, so the page below it
// starts where it ends
const emit = defineEmits<{ (event: 'syncNow'): void; (event: 'height', height: number): void }>()

// Sync now stays a tab stop while a series runs (aria-disabled, not disabled): the focus the user pressed
// it with is not lost, and a press does nothing
function onSyncNow() {
  if (!props.status.trying) emit('syncNow')
}

const root = ref<HTMLElement | null>(null)
let observer: ResizeObserver | null = null

watch(
  root,
  (element) => {
    observer?.disconnect()
    observer = null
    if (!element) {
      emit('height', 0)
      return
    }
    const report = () => emit('height', element.offsetHeight)
    report()
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(report)
    observer.observe(element)
  },
  { flush: 'post' },
)

onBeforeUnmount(() => {
  observer?.disconnect()
  emit('height', 0)
})
</script>

<style scoped>
.job-events-sync-banner {
  position: fixed;
  top: calc(var(--security-banner-height, 0px) + var(--filesystem-banner-height, 0px));
  left: 0;
  right: 0;
  z-index: 1002;
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  /* Spacing is on the children (below), not a gap: a hidden child leaves none */
  padding: 0.175rem calc(1rem - 0.375rem);
  background: #4a2116;
  border-bottom: 1px solid rgba(255, 183, 77, 0.28);
  color: #ffd8a8;
  font-size: 0.875rem;
  line-height: 1.3;
}

.job-events-sync-banner > * {
  margin: 0.125rem 0.375rem;
}

/* On a narrow screen the text takes its own lines, and the progress and the button follow */
.job-events-sync-text {
  flex: 1 1 16rem;
  min-width: 0;
}

.job-events-sync-progress {
  white-space: nowrap;
}

/* Nothing to say between series: the region stays in the accessibility tree (a region that appears
   with its text is often not read), out of the layout and out of sight, so it takes no room */
.job-events-sync-progress:empty {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
}

/* Running down to the next try: a thin bar that empties over the time left */
.job-events-sync-next-try {
  width: 4rem;
  height: 4px;
  border-radius: 2px;
  background: #ffd8a8;
  transform-origin: left;
  animation: job-events-sync-countdown linear forwards;
}

@keyframes job-events-sync-countdown {
  from {
    transform: scaleX(1);
  }

  to {
    transform: scaleX(0);
  }
}

.job-events-sync-button {
  margin-left: auto;
  padding: 0.2rem 0.75rem;
  border: 1px solid currentColor;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.job-events-sync-button[aria-disabled='true'] {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (prefers-reduced-motion: reduce) {
  .job-events-sync-next-try {
    animation: none;
  }
}
</style>
