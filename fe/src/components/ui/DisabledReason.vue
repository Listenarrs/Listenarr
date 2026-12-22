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
<!-- A button that waits for something and says what. A disabled button takes no focus and shows no
     tooltip of its own, so its wrapper carries the reason: the tooltip, and a tab stop (the keyboard
     reaches it) that screen readers read once, as "<action>, unavailable: <reason>". The button inside
     is not described by the reason a second time. When the reason goes while the wrapper holds the
     focus, the focus moves on to the button it wraps, which is enabled again.
     No reason: a plain wrapper. -->
<template>
  <span
    ref="wrapper"
    class="disabled-reason"
    :title="reason || title"
    :tabindex="reason ? 0 : undefined"
    :role="reason ? 'group' : undefined"
    :aria-label="reason ? groupName : undefined"
  >
    <slot />
  </span>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

const props = defineProps<{
  // Why the button waits; nothing when it does not
  reason?: string | null
  // The tooltip when it does not wait (the button's own name)
  title?: string
  // The action's name for the group's name when it waits, when the title is not it (no tooltip wanted)
  actionName?: string
}>()

const groupName = computed(() => {
  const action = props.actionName ?? props.title
  return action ? `${action}, unavailable: ${props.reason}` : `Unavailable: ${props.reason}`
})

const wrapper = ref<HTMLElement | null>(null)

watch(
  () => props.reason,
  async (reason) => {
    const element = wrapper.value
    // The tab stop is gone: a focus left on it would be lost
    if (reason || !element || document.activeElement !== element) return
    await nextTick()
    element.querySelector<HTMLElement>('button, [href], input, select, textarea')?.focus()
  },
)
</script>
