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
  <div data-modal-footer="true" class="modal-footer">
    <div class="modal-footer-left">
      <slot name="left">
        <!-- A disabled button takes no focus: its wrapper says why, to the keyboard too -->
        <DisabledReason v-if="showCancel" :reason="waitingReason" :action-name="cancelLabel">
          <button
            type="button"
            class="cancel-button btn"
            :disabled="disabled"
            @click="$emit('cancel')"
          >
            <PhX />
            {{ cancelLabel }}
          </button>
        </DisabledReason>
      </slot>
    </div>

    <div class="modal-footer-actions">
      <slot>
        <button
          v-if="showTest"
          type="button"
          class="btn btn-info"
          @click="$emit('test')"
          :disabled="testing"
        >
          <PhSpinner v-if="testing" class="ph-spin" />
          <PhGear v-else />
          {{ testing ? testLabelLoading : testLabel }}
        </button>

        <DisabledReason v-if="showSave" :reason="waitingReason" :action-name="saveLabel">
          <button
            type="button"
            class="btn"
            :class="saveDanger ? 'btn-danger' : 'btn-primary'"
            data-modal-save
            @click="$emit('save')"
            :disabled="saving || disabled"
          >
            <PhSpinner v-if="saving" class="ph-spin" />
            <component :is="saveIcon" v-else />
            {{ saving ? saveLabelLoading : saveLabel }}
          </button>
        </DisabledReason>
      </slot>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, type Component, type PropType } from 'vue'
import DisabledReason from '@/components/ui/DisabledReason.vue'
import { PhX, PhSpinner, PhGear, PhCheck } from '@phosphor-icons/vue'

const props = defineProps({
  showCancel: { type: Boolean, default: false },
  showTest: { type: Boolean, default: false },
  showSave: { type: Boolean, default: false },
  testing: { type: Boolean, default: false },
  saving: { type: Boolean, default: false },
  // Both buttons wait for something (the reason is said by their wrappers: a disabled button says why)
  disabled: { type: Boolean, default: false },
  disabledReason: { type: String, default: undefined },
  // The save destroys or stops something: red instead of the primary colour
  saveDanger: { type: Boolean, default: false },
  // The save button's icon: a check, or what the action does (a stop for a cancel)
  saveIcon: { type: Object as PropType<Component>, default: PhCheck },
  cancelLabel: { type: String, default: 'Cancel' },
  testLabel: { type: String, default: 'Test' },
  testLabelLoading: { type: String, default: 'Testing...' },
  saveLabel: { type: String, default: 'Save' },
  saveLabelLoading: { type: String, default: 'Saving...' },
})

// Why the buttons wait, only while they do (a reason kept while nothing waits is not said)
const waitingReason = computed(() => (props.disabled ? props.disabledReason : undefined))
</script>

<style scoped>
.modal-footer {
  display: flex;
  align-items: center;
  justify-content: space-between; /* cancel on far left, actions on far right */
  gap: 1rem;
  padding: 1rem 2rem;
  border-top: 1px solid #444;
}

.modal-footer-left {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  flex: 0 0 auto;
}

.modal-footer-actions {
  display: flex;
  gap: 0.75rem;
  align-items: center;
  margin-left: 0; /* actions sit at the right because of space-between */
}

@media (max-width: 480px) {
  /* The wrapper of an action takes the width the action took; Cancel keeps its own */
  .modal-footer-actions :deep(.disabled-reason) {
    display: flex;
    flex: 1;
  }
  .modal-footer-actions :deep(.disabled-reason .btn) {
    flex: 1;
  }

  .modal-footer {
    flex-direction: column;
    align-items: stretch;
  }
  .modal-footer-left {
    order: 0;
    margin-bottom: 0.5rem;
    align-items: flex-start;
  }
  .modal-footer-actions {
    order: 1;
    display: flex;
    gap: 0.5rem;
    justify-content: stretch;
  }
  .modal-footer-actions .btn {
    width: 100%;
  }
}
</style>
