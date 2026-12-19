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
  <div v-if="status.outOfSync" class="job-events-sync-banner" role="alert">
    <span class="job-events-sync-text">
      Couldn't sync jobs with the server. What you see may be out of date. Reload the page (F5) if
      this continues.
    </span>
    <span v-if="status.trying" class="job-events-sync-progress" data-testid="sync-progress">
      Trying again ({{ status.trying.attempt }} of {{ status.trying.of }})…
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
      :disabled="!!status.trying"
      @click="emit('syncNow')"
    >
      Sync now
    </button>
  </div>
</template>

<script setup lang="ts">
import type { SyncStatus } from '@/services/jobEvents/jobEventState'

defineProps<{
  status: SyncStatus
  // The clock the countdown runs from (ms since the epoch)
  now: number
}>()

const emit = defineEmits<{ (event: 'syncNow'): void }>()
</script>

<style scoped>
.job-events-sync-banner {
  position: fixed;
  top: calc(var(--security-banner-height, 0px) + var(--filesystem-banner-height, 0px));
  left: 0;
  right: 0;
  z-index: 1002;
  height: var(--sync-banner-height, 38px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0 1rem;
  background: #4a2116;
  border-bottom: 1px solid rgba(255, 183, 77, 0.28);
  color: #ffd8a8;
  font-size: 0.875rem;
  line-height: 1.3;
}

.job-events-sync-text {
  flex: 1;
  min-width: 0;
}

.job-events-sync-progress {
  white-space: nowrap;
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
  padding: 0.2rem 0.75rem;
  border: 1px solid currentColor;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.job-events-sync-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (prefers-reduced-motion: reduce) {
  .job-events-sync-next-try {
    animation: none;
  }
}
</style>
