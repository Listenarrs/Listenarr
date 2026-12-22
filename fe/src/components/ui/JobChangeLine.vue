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
<!-- The small line a job's row or item shows while it is revealed (it changed state in front of the
     user): for the eyes, it fades with the reveal's own timings. Screen readers get it from
     JobChangeAnnouncer, whose region stays in the page -->
<template>
  <span class="job-change-line" aria-hidden="true" data-testid="job-change-line">{{ text }}</span>
</template>

<script setup lang="ts">
defineProps<{ text: string }>()
</script>

<style scoped>
.job-change-line {
  font-size: 0.8rem;
  color: #ddd;
  /* The reveal's own timings, set by whoever holds the row or item */
  animation: job-change-line-fade var(--results-reveal-fade, 200ms) ease-in
    var(--results-reveal-hold, 300ms) both;
}

@keyframes job-change-line-fade {
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .job-change-line {
    animation: none;
  }
}
</style>
