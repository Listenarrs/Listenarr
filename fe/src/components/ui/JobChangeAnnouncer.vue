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
<!-- Says a job's change of state to screen readers: one polite region that is in the page from the
     start, its text changing as the job does (a region that appears with its text is often not
     announced). The line the eyes see is JobChangeLine. -->
<template>
  <span class="visually-hidden" role="status" data-testid="job-change-announcer">{{ text }}</span>
</template>

<script setup lang="ts">
defineProps<{ text?: string | null }>()
</script>
