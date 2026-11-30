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
<!-- A dialog around ManualBookForm: Cancel and a submit button that sends the form. -->
<template>
  <Modal :visible="true" size="md" @close="emit('close')">
    <template #header>
      <ModalHeader :title="title" @close="emit('close')" />
    </template>
    <ModalBody>
      <NoticeBox v-if="note" class="manual-book-note">
        <template #icon><PhInfo /></template>
        <p>{{ note }}</p>
      </NoticeBox>
      <ManualBookForm :form-id="formId" :initial="initial" @submit="emit('submit', $event)" />
    </ModalBody>
    <template #footer>
      <ModalFooter :showCancel="false">
        <template #left>
          <button
            type="button"
            class="btn cancel-button"
            data-testid="manual-book-cancel"
            @click="emit('close')"
          >
            <PhX :size="16" />
            Cancel
          </button>
        </template>
        <template #default>
          <button
            type="submit"
            class="btn btn-primary"
            data-testid="manual-book-submit"
            :form="formId"
          >
            <PhCheckCircle :size="16" />
            {{ submitLabel ?? 'Use these details' }}
          </button>
        </template>
      </ModalFooter>
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { useId } from 'vue'
import { PhCheckCircle, PhInfo, PhX } from '@phosphor-icons/vue'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/feedback'
import NoticeBox from '@/components/base/NoticeBox.vue'
import ManualBookForm from './ManualBookForm.vue'
import type { ManualBook, ManualBookValue } from '@/utils/manualBook'

defineProps<{
  title: string
  initial?: Partial<ManualBookValue>
  submitLabel?: string
  note?: string
}>()
const emit = defineEmits<{ close: []; submit: [book: ManualBook] }>()

// The footer's submit button sits outside the form; the form attribute binds it
const formId = `manual-book-${useId()}`
</script>

<style scoped>
.manual-book-note {
  margin-bottom: 0.75rem;
}
</style>
