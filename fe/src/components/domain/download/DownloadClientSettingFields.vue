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
  <div v-for="field in fields" :key="field.key" class="form-group">
    <Checkbox
      v-if="field.type === 'boolean'"
      :model-value="fieldValue(field) === true"
      @update:model-value="emit('updateField', field, $event)"
    >
      <strong>{{ field.label }}</strong
      ><small>{{ field.help }}</small>
    </Checkbox>
    <template v-else>
      <label :for="field.key">{{ field.label }}{{ field.required ? ' *' : '' }}</label>
      <PasswordInput
        v-if="field.type === 'password'"
        :id="field.key"
        :model-value="String(fieldValue(field) ?? '')"
        :required="field.required && !editing"
        :placeholder="editing ? '(Saved secret)' : '********'"
        autocomplete="off"
        @update:model-value="emit('updateField', field, $event)"
      />
      <select
        v-else-if="field.type === 'select'"
        :id="field.key"
        :value="fieldValue(field)"
        @change="emit('updateField', field, ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="option in field.options" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
      <input
        v-else
        :id="field.key"
        :value="fieldValue(field)"
        :required="field.required"
        :placeholder="field.placeholder"
        @input="emit('updateField', field, ($event.target as HTMLInputElement).value)"
      />
      <small>{{ field.help }}</small>
    </template>
  </div>
</template>

<script setup lang="ts">
import Checkbox from '@/components/form/Checkbox.vue'
import PasswordInput from '@/components/form/PasswordInput.vue'
import type { DownloadClientSettingField } from '@/types'

defineProps<{
  fields: DownloadClientSettingField[]
  fieldValue: (field: DownloadClientSettingField) => unknown
  editing: boolean
}>()
const emit = defineEmits<{
  updateField: [field: DownloadClientSettingField, value: unknown]
}>()
</script>

<style scoped src="./download-client-form-fields.css"></style>
