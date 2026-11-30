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
<!-- The fields of a book entered by hand. It validates on submit, then on every change, focuses the
     first invalid field and emits the normalized book. -->
<template>
  <form ref="formEl" :id="formId" class="manual-book-form" novalidate @submit.prevent="onSubmit">
    <FormField :id="`${formId}-title`" label="Title" required :error="errors.title">
      <input
        :id="`${formId}-title`"
        v-model="value.title"
        data-testid="manual-book-title"
        aria-required="true"
        :aria-invalid="!!errors.title || undefined"
        type="text"
        class="form-input"
      />
    </FormField>
    <FormField :id="`${formId}-subtitle`" label="Subtitle">
      <input
        :id="`${formId}-subtitle`"
        v-model="value.subtitle"
        data-testid="manual-book-subtitle"
        type="text"
        class="form-input"
      />
    </FormField>
    <FormField
      :id="`${formId}-authors`"
      label="Authors"
      required
      help="Separate names with commas."
      :error="errors.authors"
    >
      <input
        :id="`${formId}-authors`"
        v-model="value.authors"
        data-testid="manual-book-authors"
        aria-required="true"
        :aria-invalid="!!errors.authors || undefined"
        type="text"
        class="form-input"
      />
    </FormField>
    <FormField :id="`${formId}-narrators`" label="Narrators" help="Separate names with commas.">
      <input
        :id="`${formId}-narrators`"
        v-model="value.narrators"
        data-testid="manual-book-narrators"
        type="text"
        class="form-input"
      />
    </FormField>
    <div class="manual-book-row">
      <FormField :id="`${formId}-series`" label="Series">
        <input
          :id="`${formId}-series`"
          v-model="value.series"
          data-testid="manual-book-series"
          type="text"
          class="form-input"
        />
      </FormField>
      <FormField :id="`${formId}-series-number`" label="Number" :error="errors.seriesNumber">
        <input
          :id="`${formId}-series-number`"
          v-model="value.seriesNumber"
          data-testid="manual-book-series-number"
          aria-label="Series number"
          :aria-invalid="!!errors.seriesNumber || undefined"
          type="text"
          class="form-input"
        />
      </FormField>
    </div>
    <div class="manual-book-row">
      <FormField :id="`${formId}-year`" label="Publish year" :error="errors.publishYear">
        <input
          :id="`${formId}-year`"
          v-model="value.publishYear"
          data-testid="manual-book-year"
          :aria-invalid="!!errors.publishYear || undefined"
          type="text"
          inputmode="numeric"
          class="form-input"
        />
      </FormField>
      <FormField :id="`${formId}-language`" label="Language">
        <input
          :id="`${formId}-language`"
          v-model="value.language"
          data-testid="manual-book-language"
          type="text"
          class="form-input"
        />
      </FormField>
    </div>
    <FormField :id="`${formId}-image`" label="Cover image URL" :error="errors.imageUrl">
      <input
        :id="`${formId}-image`"
        v-model="value.imageUrl"
        data-testid="manual-book-image"
        :aria-invalid="!!errors.imageUrl || undefined"
        type="url"
        placeholder="https://"
        class="form-input"
      />
    </FormField>
    <FormField :id="`${formId}-description`" label="Description">
      <textarea
        :id="`${formId}-description`"
        v-model="value.description"
        data-testid="manual-book-description"
        rows="4"
        class="form-input"
      ></textarea>
    </FormField>
  </form>
</template>

<script setup lang="ts">
import { nextTick, reactive, ref, watch } from 'vue'
import FormField from '@/components/base/FormField.vue'
import {
  manualBookValue,
  normalizeManualBook,
  validateManualBook,
  type ManualBook,
  type ManualBookErrors,
  type ManualBookValue,
} from '@/utils/manualBook'

const props = defineProps<{ formId: string; initial?: Partial<ManualBookValue> }>()
const emit = defineEmits<{ submit: [book: ManualBook] }>()

const value = reactive<ManualBookValue>(manualBookValue(props.initial))
const errors = ref<ManualBookErrors>({})
const formEl = ref<HTMLFormElement | null>(null)
let submitAttempted = false

// After a first submit, a fixed field loses its error as soon as it is fixed
watch(
  value,
  () => {
    if (submitAttempted) errors.value = validateManualBook(value)
  },
  { deep: true },
)

async function onSubmit() {
  submitAttempted = true
  errors.value = validateManualBook(value)
  if (Object.keys(errors.value).length > 0) {
    await nextTick()
    formEl.value?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
    return
  }
  emit('submit', normalizeManualBook(value))
}
</script>

<style scoped>
.manual-book-row {
  display: grid;
  grid-template-columns: 2fr 1fr;
  gap: 0.75rem;
}

@media (max-width: 600px) {
  .manual-book-row {
    grid-template-columns: 1fr;
  }
}
</style>
