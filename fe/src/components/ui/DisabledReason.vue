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
     is not described by the reason a second time, nor is the group by a title: the tooltip is a text
     hidden from assistive technology. When the reason goes while the wrapper holds the focus, the focus
     moves on to the button it wraps if that is enabled, else to the next enabled control of its
     container (or the dialog), so it is not lost.
     No reason: a plain wrapper. -->
<template>
  <span
    ref="wrapper"
    class="disabled-reason"
    :title="reason ? undefined : title"
    :tabindex="reason ? 0 : undefined"
    :role="reason ? 'group' : undefined"
    :aria-label="reason ? groupName : undefined"
  >
    <slot />
    <span v-if="reason" class="disabled-reason-tip" aria-hidden="true">{{ reason }}</span>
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
    focusTarget(element)?.focus()
  },
)

const CONTROLS = 'button, [href], input, select, textarea, [tabindex]'
const isEnabled = (control: HTMLElement) =>
  !(control as HTMLButtonElement).disabled && control.getAttribute('aria-disabled') !== 'true'

// The wrapped control if it is enabled, else the next enabled one of the container after it (then any
// of the container's), else the dialog
function focusTarget(element: HTMLElement): HTMLElement | null {
  const own = [...element.querySelectorAll<HTMLElement>(CONTROLS)].find(isEnabled)
  if (own) return own
  const container = element.closest<HTMLElement>('[role="dialog"], form') ?? element.parentElement
  const others = [...(container?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])].filter(
    (control) => !element.contains(control) && isEnabled(control),
  )
  const after = others.find(
    (control) => element.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
  return after ?? others[0] ?? element.closest<HTMLElement>('[role="dialog"]')
}
</script>

<style scoped>
.disabled-reason {
  position: relative;
}
.disabled-reason-tip {
  display: none;
  position: absolute;
  bottom: 100%;
  left: 0;
  z-index: 10;
  width: max-content;
  max-width: 20rem;
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  background: var(--color-bg-elevated, #222);
  color: var(--color-text-primary, #fff);
  font-size: 0.8rem;
  pointer-events: none;
}
.disabled-reason:hover > .disabled-reason-tip,
.disabled-reason:focus > .disabled-reason-tip {
  display: block;
}
</style>
