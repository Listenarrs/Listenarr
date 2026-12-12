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
<!-- Asks what to do about this browser's scan when it waits for the user: whatever folder or tab the
     page shows (the scan is the browser's, kept in every tab). Gone as soon as the user decided, here
     or in another tab. -->
<template>
  <LibraryImportWaitingModal
    v-if="waiting"
    :reason="waiting.reason"
    :other-folder="otherFolder"
    :other-started-at="waiting.blockedBy.startedAt"
    @decide="decide"
    @cancel-scan="store.cancelScan(scanId)"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import LibraryImportWaitingModal from '@/components/domain/audiobook/LibraryImportWaitingModal.vue'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'

const store = useLibraryImportStore()
const rootFoldersStore = useRootFoldersStore()

const emit = defineEmits<{
  // The user followed the scan or chose to wait: the page shows the scan's folder, which the
  // question (asked on any folder) speaks of
  (event: 'decided'): void
}>()

const waiting = computed(() => store.scanTask?.waitingForUser ?? null)
const scanId = computed(() => store.scanTask?.jobExternalId ?? '')

async function decide() {
  const decidedScanId = scanId.value
  await store.stopWaitingForUser(decidedScanId)
  // Only while it is still that scan (another tab may have ended or replaced it meanwhile)
  if (store.scanTask?.jobExternalId === decidedScanId) emit('decided')
}

// The other scan's folder as the user knows it: its name when it is one of the root folders, else
// the path the server gave
const otherFolder = computed(() => {
  const path = waiting.value?.blockedBy.rootFolderPath ?? ''
  const folder = rootFoldersStore.folders.find((rootFolder) => rootFolder.path === path)
  return folder?.name || path
})
</script>
