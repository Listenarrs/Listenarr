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
<!-- A job's state in words for assistive technology, beside its bar (which is only a picture) -->
<template>
  <span class="visually-hidden" data-testid="job-state">{{ label }}</span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { JobEntry } from '@/stores/jobs'
import { JOB_BAR_STATE_LABEL, jobBarState } from '@/utils/jobBar'

const props = defineProps<{ job: JobEntry }>()

const label = computed(() => JOB_BAR_STATE_LABEL[jobBarState(props.job)])
</script>
