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
  <Modal
    :visible="visible"
    :title="editingClient ? 'Edit Download Client' : 'Add Download Client'"
    :showClose="false"
    size="lg"
    @close="closeModal"
  >
    <template #header>
      <ModalHeader
        :title="
          (editingClient ? 'Edit Download Client' : 'Add Download Client') +
          ' - ' +
          (definition?.displayName || formData.type)
        "
        :icon="PhDownload"
        @close="closeModal"
      />
    </template>
    <template #default>
      <ModalBody>
        <p v-if="catalogError" role="alert">{{ catalogError }}</p>
        <form @submit.prevent="handleSubmit">
          <FormSection title="Activation" :icon="PhToggleRight">
            <Checkbox v-model="formData.isEnabled"
              ><strong>Enable</strong><small>Enable this download client</small></Checkbox
            >
          </FormSection>
          <FormSection title="Basic" :icon="PhInfo">
            <div class="form-group">
              <label for="name">Name *</label><input id="name" v-model="formData.name" required />
            </div>
            <div class="form-group">
              <label for="type">Type *</label>
              <select id="type" v-model="formData.type" required @change="onTypeChange">
                <option v-for="client in definitions" :key="client.id" :value="client.id">
                  {{ client.displayName }}
                </option>
              </select>
            </div>
            <div class="form-group">
              <label for="host">Host *</label
              ><input
                id="host"
                v-model="formData.host"
                required
                :placeholder="formData.type + '.tld.com'"
              />
            </div>
            <div class="form-group">
              <label for="port">Port *</label
              ><input
                id="port"
                v-model.number="formData.port"
                type="number"
                required
                min="1"
                max="65535"
                :placeholder="definition?.defaultPort.toString()"
              /><small>{{ definition?.portHelp }}</small>
            </div>
            <div class="form-group">
              <label for="downloadPath">Download Path</label
              ><input
                id="downloadPath"
                v-model="formData.downloadPath"
                placeholder="Leave blank to use client's default"
              /><small>Optional: Override the download client's default save path.</small>
            </div>
            <Checkbox v-model="formData.useSSL"
              ><strong>Use SSL</strong><small>Use a secure connection</small></Checkbox
            >
          </FormSection>
          <FormSection
            v-for="group in fieldGroups"
            :key="group.name"
            :title="group.name"
            :icon="PhGear"
          >
            <div v-for="field in group.fields" :key="field.key" class="form-group">
              <Checkbox
                v-if="field.type === 'boolean'"
                :model-value="fieldValue(field) === true"
                @update:model-value="setFieldValue(field, $event)"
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
                  :required="field.required && !editingClient"
                  :placeholder="editingClient ? '(Saved secret)' : '********'"
                  autocomplete="off"
                  @update:model-value="setFieldValue(field, $event)"
                />
                <select
                  v-else-if="field.type === 'select'"
                  :id="field.key"
                  :value="fieldValue(field)"
                  @change="setFieldValue(field, ($event.target as HTMLSelectElement).value)"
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
                  @input="setFieldValue(field, ($event.target as HTMLInputElement).value)"
                />
                <small>{{ field.help }}</small>
              </template>
            </div>
          </FormSection>
          <FormSection title="Completed Download Handling" :icon="PhCheckSquare">
            <div class="form-group">
              <label for="removeCompletedDownloads">Completed Download Action</label>
              <select id="removeCompletedDownloads" v-model="formData.removeCompletedDownloads">
                <option value="none">None - Keep in client</option>
                <option value="remove">Remove - Remove from client</option>
                <option value="remove_and_delete">
                  Remove and Delete - Remove from client and delete files
                </option></select
              ><small>Action to take after a download is successfully imported.</small>
            </div>
          </FormSection>
          <FormSection v-if="editingClient?.id" title="Remote Path Mappings" :icon="PhFolder">
            <div class="form-group">
              <label for="remoteMappings">Select Remote Path Mappings</label>
              <select id="remoteMappings" v-model="remotePathMappingIds" multiple size="5">
                <option v-for="mapping in remotePathMappings" :key="mapping.id" :value="mapping.id">
                  {{ mapping.name }} — {{ mapping.remotePath }}
                </option>
              </select>
              <small>Choose one or more remote path mappings for this download client.</small>
            </div>
          </FormSection>
        </form>
      </ModalBody>
    </template>
    <template #footer>
      <ModalFooter :showCancel="false"
        ><template #left>
          <button v-if="editingClient" type="button" class="btn btn-danger" @click="handleDelete">
            <PhTrash /> Delete
          </button>
          <button type="button" class="cancel-button" @click="closeModal">
            <PhX /> Cancel
          </button> </template
        ><template #default>
          <button
            type="button"
            class="btn btn-info"
            :disabled="testing || !definition"
            @click="testConnection"
          >
            <PhSpinner v-if="testing" class="ph-spin" /><PhGear v-else />
            {{ testing ? 'Testing...' : 'Test' }}
          </button>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="saving || !definition"
            @click="handleSubmit"
          >
            <PhSpinner v-if="saving" class="ph-spin" /><PhFloppyDisk v-else />
            {{ saving ? 'Saving...' : 'Save' }}
          </button>
        </template></ModalFooter
      >
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import PasswordInput from '@/components/form/PasswordInput.vue'
import Checkbox from '@/components/form/Checkbox.vue'
import FormSection from '@/components/settings/FormSection.vue'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@/components/feedback'
import {
  PhX,
  PhTrash,
  PhSpinner,
  PhGear,
  PhFloppyDisk,
  PhDownload,
  PhInfo,
  PhCheckSquare,
  PhFolder,
  PhToggleRight,
} from '@phosphor-icons/vue'
import type {
  DownloadClientConfiguration,
  DownloadClientDefinition,
  DownloadClientSettingField,
  DownloadClientSettings,
  RemotePathMapping,
} from '@/types'
import { useToast } from '@/services/toastService'
import { useConfigurationStore } from '@/stores/configuration'
import {
  getDownloadClientDefinitions,
  getRemotePathMappings,
  testDownloadClient,
} from '@/services/api'
import { logger } from '@/utils/logger'

const props = defineProps<{ visible: boolean; editingClient: DownloadClientConfiguration | null }>()
const emit = defineEmits<{ close: []; saved: []; delete: [id: string] }>()
const configStore = useConfigurationStore()
const toast = useToast()
const saving = ref(false)
const testing = ref(false)
const catalogError = ref('')
const definitions = ref<DownloadClientDefinition[]>([])
const remotePathMappings = ref<RemotePathMapping[]>([])
const remotePathMappingIds = ref<number[]>([])
const emptyForm = (): DownloadClientConfiguration => ({
  id: '',
  name: '',
  type: '',
  host: '',
  port: 8080,
  username: '',
  password: '',
  downloadPath: '',
  useSSL: false,
  isEnabled: true,
  removeCompletedDownloads: 'none',
  settings: {},
})
const formData = ref(emptyForm())
const definition = computed(() =>
  definitions.value.find((d) => d.id.toLowerCase() === formData.value.type.toLowerCase()),
)
const fieldGroups = computed(() => {
  const groups = new Map<string, DownloadClientSettingField[]>()
  for (const field of definition.value?.settingsFields ?? []) {
    if (!groups.has(field.group)) groups.set(field.group, [])
    groups.get(field.group)!.push(field)
  }
  return [...groups].map(([name, fields]) => ({ name, fields }))
})
const fieldValue = (field: DownloadClientSettingField): unknown => {
  const value =
    field.location === 'configuration'
      ? formData.value[field.key as 'username' | 'password']
      : (formData.value.settings[field.key] ??
        (field.type === 'text' || field.type === 'password' ? '' : (field.defaultValue ?? '')))
  if (field.type === 'boolean') return String(value).toLowerCase() === 'true'
  if (field.type === 'select') {
    const text = String(value).trim().toLowerCase()
    return (
      field.options?.find(
        (option) =>
          option.value.toLowerCase() === text ||
          option.aliases?.some((alias) => alias.toLowerCase() === text),
      )?.value ?? field.defaultValue
    )
  }
  return value === 'REDACTED' && field.type === 'password' ? '' : value
}
const setFieldValue = (field: DownloadClientSettingField, value: unknown) => {
  if (field.location === 'configuration')
    formData.value[field.key as 'username' | 'password'] = String(value ?? '')
  else formData.value.settings[field.key] = value
}
const normalizeHost = (value: string) =>
  (value || '')
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/\/+$/, '')
    .split('/')[0] || ''
const onTypeChange = () => {
  formData.value.port = definition.value?.defaultPort ?? 8080
  formData.value.username = ''
  formData.value.password = ''
  formData.value.settings = {}
  for (const field of definition.value?.settingsFields ?? [])
    if (field.defaultValue !== null) setFieldValue(field, field.defaultValue)
}
const reset = () => {
  const client = props.editingClient
  formData.value = client
    ? {
        ...client,
        host: normalizeHost(client.host),
        settings: { ...client.settings },
        username: client.username || '',
        password: client.password || '',
      }
    : emptyForm()
  remotePathMappingIds.value = [...(client?.settings?.remotePathMappingIds ?? [])]
  if (!client && definitions.value.length) {
    formData.value.type = definitions.value[0]!.id
    onTypeChange()
  }
}
watch(() => [props.editingClient, props.visible], reset, { immediate: true })
watch(
  () => props.visible,
  async (visible) => {
    if (!visible) return
    catalogError.value = ''
    try {
      if (!definitions.value.length) definitions.value = await getDownloadClientDefinitions()
      if (!props.editingClient && !formData.value.type && definitions.value.length) {
        formData.value.type = definitions.value[0]!.id
        onTypeChange()
      }
    } catch (error) {
      catalogError.value =
        'Unable to load download client definitions. Reopen this dialog to retry.'
      logger.error('Failed to load download client definitions', error)
    }
    try {
      remotePathMappings.value = await getRemotePathMappings()
    } catch (error) {
      logger.debug('Failed to load remote path mappings', error)
    }
  },
  { immediate: true },
)
const buildConfiguration = (): DownloadClientConfiguration => {
  const settings: DownloadClientSettings = { ...formData.value.settings }
  // Preserve unknown saved settings for this adapter; type changes explicitly reset them.
  for (const field of definition.value?.settingsFields ?? []) {
    if (field.location !== 'settings') continue
    const raw = fieldValue(field)
    const value = field.trim && typeof raw === 'string' ? raw.trim() : raw
    if (value === '' || value == null) delete settings[field.key]
    else settings[field.key] = value
  }
  if (remotePathMappingIds.value.length)
    settings.remotePathMappingIds = [...remotePathMappingIds.value]
  else delete settings.remotePathMappingIds
  return {
    ...formData.value,
    id: props.editingClient?.id || crypto.randomUUID(),
    host: normalizeHost(formData.value.host),
    settings,
  }
}
const closeModal = () => {
  reset()
  emit('close')
}
const handleDelete = () => {
  if (props.editingClient) {
    emit('delete', props.editingClient.id)
    closeModal()
  }
}
const testConnection = async () => {
  if (!definition.value) return
  testing.value = true
  try {
    const result = await testDownloadClient(buildConfiguration())
    if (result.success)
      toast.success(
        'Connection successful',
        result.message || 'Download client connection test successful',
      )
    else toast.error('Connection failed', result.message || 'Failed to connect to download client')
  } catch (error) {
    logger.error('Failed to test download client connection:', error)
    toast.error('Test failed', 'An error occurred while testing the download client connection')
  } finally {
    testing.value = false
  }
}
const handleSubmit = async () => {
  if (!definition.value) return
  saving.value = true
  try {
    await configStore.saveDownloadClientConfiguration(buildConfiguration())
    toast.success(
      'Saved',
      `Download client ${props.editingClient ? 'updated' : 'created'} successfully`,
    )
    emit('saved')
    closeModal()
  } catch (error) {
    logger.error('Failed to save download client:', error)
    toast.error(
      'Save failed',
      `Failed to save download client: ${error instanceof Error ? error.message : 'Unknown error'}`,
    )
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
/* Modal-specific styling moved to shared `modals.css` */
.modal-body {
  padding: 2rem;
  overflow-y: auto;
  flex: 1;
}

.form-section {
  margin-bottom: 2rem;
}

.form-section:last-child {
  margin-bottom: 0;
}

.form-section h3 {
  color: #fff;
  font-size: 1.1rem;
  margin: 0 0 1rem 0;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid #444;
}

.form-group {
  margin-bottom: 1.5rem;
}

.form-group:last-child {
  margin-bottom: 0;
}

.form-group label {
  display: block;
  color: #fff;
  font-weight: 500;
  font-size: 0.95rem;
}

.form-group input,
.form-group select {
  width: 100%;
  padding: 0.75rem;
  background-color: #1a1a1a;
  border: 1px solid #444;
  border-radius: 6px;
  color: #fff;
  font-size: 0.95rem;
  transition: all 0.2s;
}

.form-group input:focus,
.form-group select:focus {
  outline: none;
  border-color: var(--brand-focus);
  box-shadow: 0 0 0 3px rgba(var(--brand-rgb), 0.1);
}

.form-group small {
  display: block;
  margin-top: 0.5rem;
  color: #999;
  font-size: 0.85rem;
}

/* Download client modal overrides */
.checkbox-group label:hover {
  border-color: var(--brand-500);
  background-color: #222;
}
.checkbox-group label span {
  flex: 1;
}

/* modal-footer styles are centralized in src/assets/modals.css; this modal prefers space-between layout */
.modal-footer {
  justify-content: space-between;
}

/* Buttons are centralized in `src/assets/buttons.css`. Use `.btn`, `.btn-danger` and layout helpers here when necessary. */

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-danger:hover:not(:disabled) {
  background-color: #d32f2f;
  transform: translateY(-1px);
}

/* Button color variants centralized in `src/assets/modals.css` - use `.btn` / `.btn-primary` */

.ph-spin {
  animation: spin 1s linear infinite;
}

/* @keyframes spin is centralized in src/assets/animations.css */

@media (max-width: 768px) {
  .modal-overlay {
    padding: 1rem;
  }

  .modal-footer {
    flex-wrap: wrap;
  }

  .btn {
    flex: 1;
    justify-content: center;
    min-width: 120px;
  }

  .btn-danger {
    flex-basis: 100%;
  }
}
</style>
