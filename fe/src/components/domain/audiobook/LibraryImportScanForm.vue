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
  <div class="scan-controls">
    <div class="folder-select-wrap">
      <label class="control-label" for="library-import-folder">Root folder</label>
      <select
        id="library-import-folder"
        v-model="selectedFolderId"
        class="folder-select"
        @change="emit('folderChange')"
      >
        <option
          v-for="rootFolder in rootFoldersStore.folders"
          :key="rootFolder.id"
          :value="rootFolder.id"
        >
          {{ rootFolder.name || rootFolder.path }}
        </option>
      </select>
    </div>

    <button
      class="btn btn-secondary btn-sm"
      :disabled="!filesystemReadinessStore.filesystemReady"
      :title="
        !filesystemReadinessStore.filesystemReady
          ? 'Available after library filesystem initialization completes'
          : undefined
      "
      @click="emit('chooseFolder')"
    >
      <PhFolderPlus :size="15" />
      Choose another folder...
    </button>

    <button
      class="btn btn-primary btn-sm"
      data-testid="scan-button"
      :disabled="!selectedFolderId || !filesystemReadinessStore.filesystemReady"
      :title="
        !filesystemReadinessStore.filesystemReady
          ? 'Available after library filesystem initialization completes'
          : undefined
      "
      @click="emit('scan')"
    >
      <PhMagnifyingGlass :size="15" />
      Scan
    </button>

    <!-- Enabled only while the folder shown is being scanned. The reason, when it waits for something, is
         on a wrapper (a disabled button shows no tooltip in every browser, and takes no focus) -->
    <DisabledReason
      class="cancel-scan-wrap"
      :reason="cancelBlockedReason"
      action-name="Cancel Scan"
    >
      <button
        class="btn btn-danger btn-sm"
        data-testid="cancel-scan-button"
        :disabled="store.scanStatus !== 'scanning' || !!cancelBlockedReason"
        @click="emit('cancel')"
      >
        <PhStop :size="15" />
        Cancel Scan
      </button>
    </DisabledReason>
  </div>
</template>

<script setup lang="ts">
import { PhFolderPlus, PhMagnifyingGlass, PhStop } from '@phosphor-icons/vue'
import DisabledReason from '@/components/ui/DisabledReason.vue'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import { useLibraryImportStore } from '@/stores/libraryImport'
import { useRootFoldersStore } from '@/stores/rootFolders'

// The form of a Library Import scan: the folder to scan, Choose another folder, Scan and Cancel Scan.
// What each does is the page's: this only asks for it
defineProps<{ cancelBlockedReason?: string }>()
const selectedFolderId = defineModel<number | null>({ required: true })
const emit = defineEmits<{
  folderChange: []
  chooseFolder: []
  scan: []
  cancel: []
}>()

const store = useLibraryImportStore()
const rootFoldersStore = useRootFoldersStore()
const filesystemReadinessStore = useFilesystemReadinessStore()
</script>

<style scoped>
/* The wrapper carries the tooltip of a disabled Cancel Scan and takes the button's place in the row */
.cancel-scan-wrap {
  display: inline-flex;
}

.scan-controls {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.control-label {
  font-size: 0.8rem;
  color: #888;
  margin-right: 0.25rem;
}

.folder-select-wrap {
  display: flex;
  align-items: center;
  gap: 0.4rem;
}

.folder-select {
  appearance: none;
  -webkit-appearance: none;
  background: #2a2a2a;
  background-image:
    linear-gradient(45deg, transparent 50%, #9aa3b2 50%),
    linear-gradient(135deg, #9aa3b2 50%, transparent 50%);
  background-position:
    calc(100% - 1rem) calc(50% - 0.1rem),
    calc(100% - 0.7rem) calc(50% - 0.1rem);
  background-size:
    0.35rem 0.35rem,
    0.35rem 0.35rem;
  background-repeat: no-repeat;
  border: 1px solid #444;
  border-radius: 4px;
  color: #e0e0e0;
  font-size: 0.85rem;
  padding: 0.4rem 2rem 0.4rem 0.6rem;
  height: var(--control-height, 40px);
  box-sizing: border-box;
  cursor: pointer;
  min-width: 180px;
}

.folder-select:focus-visible {
  outline: 2px solid rgba(99, 102, 241, 0.45);
  outline-offset: 1px;
}

@media (max-width: 720px) {
  .scan-controls {
    flex-direction: column;
    align-items: stretch;
  }

  .folder-select-wrap {
    width: 100%;
  }

  .folder-select {
    flex: 1;
    min-width: 0;
  }

  .scan-controls .btn {
    width: 100%;
    justify-content: center;
  }
}
</style>
