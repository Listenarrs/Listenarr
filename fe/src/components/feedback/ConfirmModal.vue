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
  <Modal :visible="visible" :size="size" @close="onClose">
    <template #header>
      <ModalHeader :title="title" @close="onClose" :icon="icon" :iconLabel="iconLabel" />
    </template>

    <template #default>
      <ModalBody>
        <div class="confirm-message">
          <slot>{{ message }}</slot>
        </div>
      </ModalBody>
    </template>

    <template #footer>
      <ModalFooter>
        <template #left>
          <button
            type="button"
            class="cancel-button btn"
            :disabled="actionsDisabled"
            @click="onCancel"
          >
            <PhX />
            {{ cancelLabel }}
          </button>
        </template>
        <!-- A danger confirm destroys or stops something (red); a plain one is the primary action -->
        <button
          type="button"
          class="btn"
          :class="danger ? 'btn-danger' : 'btn-primary'"
          :disabled="confirming || actionsDisabled"
          @click="onConfirm"
        >
          <PhSpinner v-if="confirming" class="ph-spin" />
          <PhCheck v-else />
          {{ confirming ? CONFIRMING_LABEL : confirmLabel }}
        </button>
      </ModalFooter>
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { PhCheck, PhSpinner, PhX } from '@phosphor-icons/vue'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@/components/feedback'
import type { Component } from 'vue'

// The confirm button while confirming, as the shared footer says it
const CONFIRMING_LABEL = 'Saving...'

const props = withDefaults(
  defineProps<{
    visible?: boolean
    title?: string
    message?: string
    confirmLabel?: string
    cancelLabel?: string
    size?: 'sm' | 'md' | 'lg'
    confirming?: boolean
    // The confirm destroys or stops something: shown as a danger action
    danger?: boolean
    // Neither answer can be given meanwhile (its content is changing), closing included
    actionsDisabled?: boolean
    // The left answer is not a plain cancel (Follow, Use its results): closing the modal emits
    // close instead of cancel
    separateClose?: boolean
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
    danger: false,
    actionsDisabled: false,
    separateClose: false,
  },
)

const emit = defineEmits(['confirm', 'cancel', 'close'])

function onConfirm() {
  emit('confirm')
}
function onCancel() {
  if (props.actionsDisabled) return
  emit('cancel')
}
function onClose() {
  if (props.actionsDisabled) return
  emit(props.separateClose ? 'close' : 'cancel')
}
</script>

<style scoped>
.confirm-message {
  color: #ddd;
}
</style>
