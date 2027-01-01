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
<!-- A scan of this page waits for the user: it is queued behind another job. The user queues it (the
     page then settles nothing for them), or cancels their own scan, which never cancels the other
     one. No way to close it: closing would be no answer, and the scan would go on waiting. -->
<template>
  <Modal :visible="true" size="md" :show-close="false" data-testid="waiting-modal">
    <template #header>
      <ModalHeader title="Another scan is running: yours starts after it" :show-close="false" />
    </template>
    <ModalBody>
      <p class="waiting-text">
        Queue your scan to start after it, or cancel your scan. Canceling yours does not stop the
        other one.
      </p>
      <dl class="waiting-details">
        <dt>Folder</dt>
        <dd>{{ otherFolder }}</dd>
        <dt>Started</dt>
        <dd>{{ startedClock }}</dd>
      </dl>
    </ModalBody>
    <template #footer>
      <ModalFooter>
        <template #left>
          <button
            type="button"
            class="btn"
            data-testid="waiting-cancel"
            @click="emit('cancel-scan')"
          >
            <PhX />
            Cancel my scan
          </button>
        </template>
        <button
          ref="decideButton"
          type="button"
          class="btn btn-primary"
          data-testid="waiting-decide"
          @click="emit('decide')"
        >
          <PhCheck />
          Queue my scan
        </button>
      </ModalFooter>
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { PhCheck, PhX } from '@phosphor-icons/vue'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/feedback'
import { formatClockTime } from '@/utils/jobDisplay'

const props = defineProps<{
  // The other scan: its folder (named, or its path) and when it started
  otherFolder: string
  otherStartedAt: string
}>()

const emit = defineEmits<{
  // Queue my scan: the page settles nothing for the user from now on
  (event: 'decide'): void
  // This page's own scan canceled (never the other browser's)
  (event: 'cancel-scan'): void
}>()

const startedClock = computed(() => formatClockTime(props.otherStartedAt))

// The question is asked: the keyboard and screen readers start on its answer
const decideButton = ref<HTMLButtonElement | null>(null)
onMounted(() => void nextTick(() => decideButton.value?.focus()))
</script>

<style scoped>
/* The modal body sets no text colour: the page default is dark on the dark panel */
.waiting-text {
  margin: 0 0 0.75rem;
  color: #ddd;
}

.waiting-details {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.35rem 1rem;
  margin: 0;
}

.waiting-details dt {
  color: #888;
}

.waiting-details dd {
  margin: 0;
  color: #ddd;
  overflow-wrap: anywhere;
}
</style>
