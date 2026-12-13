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
<!-- A job's phase: In progress, Finished (or Canceled, Failed) or Stale -->
<template>
  <span class="job-phase-tag" :class="`job-phase-tag--${tag.tag}`" data-testid="job-phase">
    {{ tag.label }}
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { JobEntry } from '@/stores/jobs'
import { jobTag } from '@/utils/jobDisplay'

const props = defineProps<{ job: JobEntry }>()

const tag = computed(() => jobTag(props.job))
</script>

<style scoped>
.job-phase-tag {
  display: inline-block;
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  border: 1px solid currentColor;
  font-size: 0.7rem;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

/* The colours of the status badges of the same meaning (GridStatusBadge): In progress is Running,
   Finished is Done, Canceled is Canceled */
.job-phase-tag--in-progress {
  color: var(--grid-status-running);
}

.job-phase-tag--finished {
  color: var(--grid-status-done);
}

.job-phase-tag--failed {
  color: var(--grid-status-failed);
}

.job-phase-tag--canceled {
  color: var(--status-warning);
}

.job-phase-tag--stale {
  color: #adb5bd;
}
</style>
