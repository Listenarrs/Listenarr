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
     hidden from assistive technology.
     The tooltip is drawn at the page's level (teleported to the body, placed from the wrapper's
     position): inside a grid cell or a modal it would be cut by their overflow. It shows on hover and
     on the keyboard focus of the wrapper, above it (below when there is no room above), and keeps to the
     viewport: aligned to the wrapper's right edge when it would pass the right one.
     When the reason goes while the wrapper holds the focus, the focus moves on to the button it wraps
     if that is enabled, else to the next enabled control of its container (or the dialog), so it is not
     lost.
     No reason: a plain wrapper. -->
<template>
  <span
    ref="wrapper"
    class="disabled-reason"
    :title="reason ? undefined : title"
    :tabindex="reason ? 0 : undefined"
    :role="reason ? 'group' : undefined"
    :aria-label="reason ? groupName : undefined"
    :data-tip-id="reason ? tipId : undefined"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    @focus="focused = true"
    @blur="focused = false"
  >
    <slot />
    <Teleport v-if="reason" to="body">
      <span
        :id="tipId"
        ref="tip"
        class="disabled-reason-tip"
        :class="{ 'disabled-reason-tip--open': open }"
        :style="placement"
        aria-hidden="true"
        >{{ reason }}</span
      >
    </Teleport>
  </span>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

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
const tip = ref<HTMLElement | null>(null)

// The id of the tooltip text: the page finds it from the wrapper (the tooltip is not inside it)
const tipId = `disabled-reason-tip-${Math.random().toString(36).slice(2, 10)}`

const hovered = ref(false)
const focused = ref(false)
const open = computed(() => !!props.reason && (hovered.value || focused.value))
// Where the tooltip stands, in the viewport's coordinates: hidden until it is placed
const placement = ref<Record<string, string>>({ visibility: 'hidden' })

const GAP_PX = 6
const VIEWPORT_MARGIN_PX = 8

function place() {
  const anchor = wrapper.value?.getBoundingClientRect()
  const box = tip.value?.getBoundingClientRect()
  if (!anchor || !box) return
  const width = document.documentElement.clientWidth
  let left = anchor.left
  // Past the right edge: the tooltip ends where the wrapper does, and never leaves the left one
  if (left + box.width > width - VIEWPORT_MARGIN_PX) left = anchor.right - box.width
  left = Math.max(VIEWPORT_MARGIN_PX, left)
  // Above the wrapper, below it when there is no room above
  let top = anchor.top - box.height - GAP_PX
  if (top < VIEWPORT_MARGIN_PX) top = anchor.bottom + GAP_PX
  placement.value = { left: `${left}px`, top: `${top}px`, visibility: 'visible' }
}

// The page moves under an open tooltip (scroll in a grid, a resized window): it follows the wrapper
function follow() {
  if (open.value) place()
}

watch(open, async (isOpen) => {
  if (!isOpen) {
    placement.value = { visibility: 'hidden' }
    window.removeEventListener('scroll', follow, true)
    window.removeEventListener('resize', follow)
    return
  }
  // Measured once it is displayed
  await nextTick()
  place()
  window.addEventListener('scroll', follow, true)
  window.addEventListener('resize', follow)
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', follow, true)
  window.removeEventListener('resize', follow)
})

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

// What a keyboard reaches: not what is hidden, nor what only a script focuses, nor another wrapper
const CONTROLS = 'button, [href], input, select, textarea, [tabindex]'
const isUsable = (control: HTMLElement) =>
  !(control as HTMLButtonElement).disabled &&
  control.getAttribute('tabindex') !== '-1' &&
  control.getAttribute('aria-disabled') !== 'true' &&
  !control.matches('.disabled-reason') &&
  !control.closest('[hidden], [aria-hidden="true"], [inert]') &&
  getComputedStyle(control).visibility !== 'hidden' &&
  getComputedStyle(control).display !== 'none'

// The wrapped control if it is enabled, else the next enabled one of the container after it (then any
// of the container's), else the dialog
function focusTarget(element: HTMLElement): HTMLElement | null {
  const own = [...element.querySelectorAll<HTMLElement>(CONTROLS)].find(isUsable)
  if (own) return own
  const container = element.closest<HTMLElement>('[role="dialog"], form') ?? element.parentElement
  const others = [...(container?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])].filter(
    (control) => !element.contains(control) && isUsable(control),
  )
  const after = others.find(
    (control) => element.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
  return after ?? others[0] ?? element.closest<HTMLElement>('[role="dialog"]')
}
</script>

<style>
/* Not scoped, not in the wrapper: the tooltip is a child of the body */
:root {
  /* Above the overlay of a modal (3000, modals.css), whichever of the two is drawn last */
  --disabled-reason-tip-layer: 3100;
}
.disabled-reason {
  position: relative;
}
/* A disabled button gets no mouse events in some browsers, and the wrapper none of its hover: the pointer
   goes through the button to the wrapper, which shows the tooltip. The button takes no click or focus
   when disabled anyway */
.disabled-reason :disabled {
  pointer-events: none;
}
/* The pointer is over the wrapper then, not the button: the wrapper shows the button's not-allowed cursor */
.disabled-reason:has(:disabled) {
  cursor: not-allowed;
}
.disabled-reason-tip {
  display: none;
  position: fixed;
  z-index: var(--disabled-reason-tip-layer);
  width: max-content;
  max-width: min(20rem, calc(100vw - 1rem));
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  background: var(--color-bg-elevated, #222);
  color: var(--color-text-primary, #fff);
  font-size: 0.8rem;
  pointer-events: none;
}
.disabled-reason-tip--open {
  display: block;
}
</style>
