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
<!-- The sync banner of this tab, fed by the job event service: shown while the tab is out of sync -->
<template>
  <JobEventsSyncBanner
    :status="status"
    :now="now"
    @sync-now="service.syncNow()"
    @height="emit('height', $event)"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import JobEventsSyncBanner from '@/components/ui/JobEventsSyncBanner.vue'
import { getJobEventService } from '@/services/jobEvents'

// The banner's height, for the app to offset the page by
const emit = defineEmits<{ (event: 'height', height: number): void }>()

const service = getJobEventService()
const status = service.status
// The countdown runs from now, read again whenever the next try is set
const now = computed(() => {
  void status.trying?.nextTryAt
  return Date.now()
})
</script>
