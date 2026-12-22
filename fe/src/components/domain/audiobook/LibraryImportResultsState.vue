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
<template>
  <!-- The server no longer has the folder's results: its latest scan ended without them, or the rows
       were cleared because it has none -->
  <div class="state-panel" :data-testid="kind === 'gone' ? 'results-gone' : undefined">
    <template v-if="kind === 'gone'">
      <PhClockCounterClockwise class="state-icon" />
      <h3>Results no longer available</h3>
      <p>
        The server no longer has the results of the last scan of this folder (it restarted, or they
        expired after an hour). Scan again to see them.
      </p>
    </template>
    <template v-else-if="kind === 'none'">
      <PhMagnifyingGlass class="state-icon" />
      <h3>No scan results yet</h3>
      <p>Click <strong>Scan</strong> to find unmatched audio files in this folder.</p>
    </template>
    <template v-else>
      <PhCheckCircle class="state-icon ok" />
      <h3>All files are in your library</h3>
      <p>No unmatched audio files were found.</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { PhCheckCircle, PhClockCounterClockwise, PhMagnifyingGlass } from '@phosphor-icons/vue'

defineProps<{ kind: 'gone' | 'none' | 'empty' }>()
</script>

<style scoped>
.state-panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 4rem 2rem;
  text-align: center;
  color: #888;
}

.state-icon {
  font-size: 3rem;
  width: 3rem;
  height: 3rem;
  color: #555;
  margin-bottom: 1rem;
}

.state-icon.ok {
  color: #22c55e;
}

.state-panel h3 {
  color: #ccc;
  margin: 0 0 0.5rem;
}

.state-panel p {
  margin: 0;
  font-size: 0.875rem;
}
</style>
