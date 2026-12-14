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
<!-- A row's status in a list page (a download, a job), coloured by status -->
<template>
  <span :class="['status-badge', status]">{{ label }}</span>
</template>

<script setup lang="ts">
defineProps<{
  // Activity: downloading, queued, paused, completed, failed, processing, importpending,
  // importblocked, imported, moving (a library move). Jobs: queued, waiting, running, done, failed, canceled.
  status: string
  label: string
}>()
</script>

<style scoped>
.status-badge {
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
  font-size: 0.7rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.3px;
  display: inline-block;
}

.status-badge.completed,
.status-badge.done {
  background-color: color-mix(in srgb, var(--grid-status-done) 15%, transparent);
  color: var(--grid-status-done);
}

.status-badge.downloading,
.status-badge.running {
  background-color: color-mix(in srgb, var(--grid-status-running) 15%, transparent);
  color: var(--grid-status-running);
}

.status-badge.failed,
.status-badge.importblocked {
  background-color: color-mix(in srgb, var(--grid-status-failed) 15%, transparent);
  color: var(--grid-status-failed);
}

.status-badge.paused {
  background-color: rgba(255, 212, 59, 0.15);
  color: #ffd43b;
}

/* Canceled is the app's orange, as a canceled search, Repair or a job's Canceled tag */
.status-badge.canceled {
  background-color: color-mix(in srgb, var(--status-warning) 15%, transparent);
  color: var(--status-warning);
}

/* A job waiting for the user: not the orange of a canceled one */
.status-badge.waiting {
  background-color: color-mix(in srgb, var(--grid-status-waiting) 15%, transparent);
  color: var(--grid-status-waiting);
}

.status-badge.queued {
  background-color: rgba(134, 142, 150, 0.15);
  color: #868e96;
}

.status-badge.processing,
.status-badge.moving {
  background-color: rgba(190, 75, 219, 0.15);
  color: #be4bdb;
}

.status-badge.importpending {
  background-color: rgba(255, 146, 43, 0.15);
  color: #ff922b;
}

.status-badge.imported {
  background-color: rgba(32, 201, 151, 0.15);
  color: #20c997;
}
</style>
