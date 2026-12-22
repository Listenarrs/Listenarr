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
  <Modal :visible="visible" :size="size" @close="onCancel">
    <template #header>
      <ModalHeader :title="title" @close="onCancel" :icon="icon" :iconLabel="iconLabel" />
    </template>

    <template #default>
      <ModalBody>
        <div class="confirm-message">
          <slot>{{ message }}</slot>
        </div>
      </ModalBody>
    </template>

    <template #footer>
      <ModalFooter
        show-cancel
        show-save
        :saving="confirming"
        :disabled="disabled"
        :disabled-reason="disabledReason"
        :save-danger="danger"
        :save-icon="confirmIcon"
        :cancel-label="cancelLabel"
        :save-label="confirmLabel"
        :save-label-loading="CONFIRMING_LABEL"
        @cancel="onCancel"
        @save="onConfirm"
      />
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@/components/feedback'
import type { Component } from 'vue'
import { PhCheck } from '@phosphor-icons/vue'

// The confirm button while confirming (a search, a delete: not only a save)
const CONFIRMING_LABEL = 'Working...'

withDefaults(
  defineProps<{
    visible?: boolean
    title?: string
    message?: string
    confirmLabel?: string
    cancelLabel?: string
    size?: 'sm' | 'md' | 'lg'
    confirming?: boolean
    // Both buttons wait for something, the reason as their title
    disabled?: boolean
    disabledReason?: string
    // The confirm destroys or stops something: shown as a danger action (red), a plain one is the
    // primary action
    danger?: boolean
    // The confirm button's icon, a check unless the action says what it does
    confirmIcon?: Component
    icon?: Component | undefined
    iconLabel?: string | undefined
  }>(),
  {
    visible: false,
    title: 'Confirm',
    message: '',
    confirmLabel: 'Confirm',
    cancelLabel: 'Cancel',
    size: 'sm',
    confirming: false,
    disabled: false,
    disabledReason: undefined,
    danger: false,
    confirmIcon: PhCheck,
  },
)

const emit = defineEmits(['confirm', 'cancel'])

function onConfirm() {
  emit('confirm')
}
function onCancel() {
  emit('cancel')
}
</script>

<style scoped>
.confirm-message {
  color: #ddd;
}
</style>
