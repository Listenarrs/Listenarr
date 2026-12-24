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
<!-- What the bars of the jobs mean (Jobs page, cog): the Repair legend with the jobs' states -->
<template>
  <div
    class="job-legend"
    :class="{ 'job-legend--compact': compact }"
    role="group"
    aria-label="What the bars mean"
    data-testid="jobs-legend"
  >
    <MatchLegend :legend-entries="JOB_BAR_LEGEND" />
  </div>
</template>

<script setup lang="ts">
import MatchLegend from '@/components/domain/bookMatch/MatchLegend.vue'
import { JOB_BAR_LEGEND } from '@/utils/jobBar'

// Compact: the cog's narrow dropdown, in a smaller type with less room between entries
withDefaults(defineProps<{ compact?: boolean }>(), { compact: false })
</script>

<style scoped>
.job-legend {
  padding: 0.5rem 0.75rem;
}

.job-legend--compact {
  padding: 0.4rem 0.9rem;
}

.job-legend--compact :deep(.match-legend) {
  gap: 0.2rem 0.6rem;
  font-size: 0.7rem;
}
</style>
