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
<!-- A job's state bar (Jobs page rows, cog items): the Repair bar, named for assistive technology.
     StatusBar is absolutely positioned, so this wrapper gives it its room. -->
<template>
  <div
    class="job-bar"
    role="progressbar"
    :aria-label="`${job.title}: ${look.state}`"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="job.kind === 'move' && look.state === 'running' ? look.percent : undefined"
    :aria-valuetext="look.state"
    data-testid="job-bar"
    :data-state="look.state"
  >
    <StatusBar :tone="look.tone" :is-breathing="look.isBreathing" :percent="look.percent" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import StatusBar from '@/components/base/StatusBar.vue'
import type { JobEntry } from '@/stores/jobs'
import { jobBarLook } from '@/utils/jobBar'

const props = defineProps<{ job: JobEntry }>()

const look = computed(() => jobBarLook(props.job))
</script>

<style scoped>
/* The bar's own 3px, full width of what holds it */
.job-bar {
  position: relative;
  width: 100%;
  height: 3px;
}
</style>
