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
<!-- Cancel of a scan another browser started (this page's start joined it): canceling it stops it
     there too, so the user confirms first, or closes and leaves it running. -->
<template>
  <ConfirmModal
    :visible="true"
    title="Cancel a scan started from another browser?"
    confirm-label="Cancel the scan"
    cancel-label="Close"
    :danger="true"
    :confirm-icon="PhStop"
    size="md"
    data-testid="cancel-joined-modal"
    @confirm="emit('confirm')"
    @cancel="emit('close')"
  >
    <p>
      This scan was started from another browser. Canceling it stops it there too, and may disturb
      another user.
    </p>
  </ConfirmModal>
</template>

<script setup lang="ts">
import { PhStop } from '@phosphor-icons/vue'
import { ConfirmModal } from '@/components/feedback'

const emit = defineEmits<{
  (event: 'confirm'): void
  (event: 'close'): void
}>()
</script>
