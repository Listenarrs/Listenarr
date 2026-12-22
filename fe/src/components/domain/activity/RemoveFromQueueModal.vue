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
<!-- Asks before removing a download from Activity. Its client may no longer have it: then only
     the Listenarr record goes. -->
<template>
  <Modal :visible="visible" size="md" @close="emit('cancel')">
    <template #header>
      <ModalHeader title="Remove from Queue" :icon="PhWarningCircle" @close="emit('cancel')" />
    </template>

    <template #default>
      <ModalBody>
        <p v-if="clientHasQueueEntry !== false" class="intro-text">
          Are you sure you want to remove this download?
        </p>
        <p v-else class="intro-text">
          This download was not found in the selected download client's queue. Do you want to remove
          it from Listenarr only (this will delete the record from Listenarr's downloads)?
        </p>
        <div class="remove-item-info">
          <strong>{{ title }}</strong>
          <div class="item-details">
            <span v-if="queueItem?.downloadClient">
              <PhDesktop />
              {{ queueItem.downloadClient }}
            </span>
            <span>
              <PhChartBar />
              {{ queueItem?.progress.toFixed(1) }}% complete
            </span>
          </div>
        </div>
        <p v-if="clientHasQueueEntry !== false" class="warning-text">
          <PhInfo />
          This will remove the download from your download client. Files may or may not be deleted
          depending on your client settings.
        </p>
        <p v-else class="warning-text">
          <PhInfo />
          The download was not found in the remote client's queue. Removing it here will only delete
          the Listenarr record (no action will be taken against the remote client).
        </p>
      </ModalBody>
    </template>

    <template #footer>
      <ModalFooter>
        <template #left>
          <button type="button" class="btn btn-secondary" @click="emit('cancel')">Cancel</button>
        </template>
        <button type="button" class="btn btn-danger" :disabled="removing" @click="emit('confirm')">
          <component :is="removing ? PhSpinner : PhTrash" />
          {{
            removing
              ? 'Removing...'
              : clientHasQueueEntry === false
                ? 'Remove from Listenarr'
                : 'Remove'
          }}
        </button>
      </ModalFooter>
    </template>
  </Modal>
</template>

<script setup lang="ts">
import {
  PhChartBar,
  PhDesktop,
  PhInfo,
  PhSpinner,
  PhTrash,
  PhWarningCircle,
} from '@phosphor-icons/vue'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/feedback'

defineProps<{
  visible: boolean
  queueItem: { downloadClient?: string; progress: number } | null
  // The title shown for it (the library's title when known)
  title: string
  // Whether its client's queue has it: null while unknown
  clientHasQueueEntry: boolean | null
  removing: boolean
}>()

const emit = defineEmits<{
  (event: 'confirm'): void
  (event: 'cancel'): void
}>()
</script>

<style scoped>
.intro-text {
  color: #adb5bd;
  margin: 0 0 1rem 0;
  font-size: 1rem;
  line-height: 1.5;
}

.remove-item-info {
  background-color: rgba(0, 0, 0, 0.3);
  border-left: 4px solid #ffd43b;
  padding: 1rem;
  border-radius: 6px;
  margin-bottom: 1rem;
}

.remove-item-info strong {
  color: white;
  display: block;
  margin-bottom: 0.5rem;
  font-size: 1rem;
  font-weight: 500;
}

.item-details {
  display: flex;
  gap: 1rem;
  font-size: 0.875rem;
  color: #868e96;
  flex-wrap: wrap;
}

.item-details span {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}

.item-details svg {
  width: 14px;
  height: 14px;
}

.warning-text {
  color: #ffd43b;
  font-size: 0.875rem;
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  background-color: rgba(255, 212, 59, 0.1);
  padding: 0.875rem;
  border-radius: 6px;
  margin: 0;
  border: 1px solid rgba(255, 212, 59, 0.25);
  line-height: 1.5;
}

.warning-text svg {
  flex-shrink: 0;
  margin-top: 0.1rem;
  width: 18px;
  height: 18px;
}
</style>
