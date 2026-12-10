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
<!-- The latest scan of the folder shown ended without results: it failed, or it was canceled. Why
     (and who canceled it), in place of older results -->
<template>
  <div class="scan-error" role="alert" data-testid="scan-error">
    <PhWarningCircle
      class="scan-error-icon"
      :class="{ 'scan-error-icon-canceled': task.status === 'canceled' }"
      :size="40"
    />
    <h3>{{ failure.reason }}</h3>
    <p>{{ failure.description }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { PhWarningCircle } from '@phosphor-icons/vue'
import type { LibraryImportScanTask } from '@/stores/libraryImport'
import { describeScanFailure } from '@/utils/libraryImportScanFailure'

const props = defineProps<{ task: LibraryImportScanTask }>()

const failure = computed(() => describeScanFailure(props.task))
</script>

<style scoped>
.scan-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
  padding: 3rem 1rem;
  text-align: center;
}

.scan-error-icon {
  color: #ef4444;
}

/* Canceled is the app's orange, failed its red */
.scan-error-icon-canceled {
  color: var(--status-warning);
}

.scan-error h3 {
  margin: 0;
  color: #e0e0e0;
  font-size: 1.05rem;
}

.scan-error p {
  max-width: 34rem;
  margin: 0;
  color: #9aa3b2;
  font-size: 0.875rem;
}
</style>
