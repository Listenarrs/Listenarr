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
<!-- What a request is waited for and answered with: the content, greyed out under a spinning wheel
     (with a line saying what is waited for) while the request runs, then a check or warning icon
     with a line saying how it was answered, readable for holdMs, then fading out over fadeMs while the
     content comes out of the grey. Nothing in it can be clicked meanwhile; with reduced motion there
     is no animation, the line stays for the same time. The content marks what is greyed out with
     results-reveal-target. Timings: utils/resultsReveal, the end of the reveal: useResultsReveal.
     name gives the ids and classes ("<name>-pending", "<name>-pending-text", "<name>-found") -->
<template>
  <div
    class="results-reveal"
    :class="[
      {
        'results-reveal-pending': isPending,
        'results-reveal-revealing': isRevealing,
        'results-reveal-backdrop': backdrop,
        [`${name}-pending`]: isPending,
        [`${name}-revealing`]: isRevealing,
      },
    ]"
    :style="{
      '--results-reveal-hold': `${holdMs ?? resultsReveal.holdMs}ms`,
      '--results-reveal-fade': `${resultsReveal.fadeMs}ms`,
    }"
    :aria-busy="backdrop ? undefined : isBusy"
    :data-testid="name"
  >
    <!-- Library Import: only the content is busy and out of reach (inert), never the live region
         below, which a busy ancestor would hold back until the line is gone -->
    <div
      v-if="backdrop"
      class="results-reveal-content"
      :aria-busy="isBusy"
      :inert="isBusy || undefined"
      :data-testid="`${name}-content`"
    >
      <slot />
    </div>
    <slot v-else />
    <!-- Library Import only: a region that stays, whose text changes, is announced where a line that
         appears with its region often is not. Hidden from sight (the card shows the line) -->
    <span
      v-if="backdrop"
      class="results-reveal-live"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      :data-testid="`${name}-live`"
      >{{ announcedText }}</span
    >
    <span v-if="isPending" class="results-reveal-overlay" :data-testid="`${name}-pending`">
      <span class="results-reveal-card">
        <PhSpinner class="ph-spin" :size="28" />
        <span class="results-reveal-text" :data-testid="`${name}-pending-text`">{{
          pendingText
        }}</span>
      </span>
    </span>
    <span
      v-else-if="isRevealing"
      class="results-reveal-overlay results-reveal-found"
      :class="`results-reveal-${revealTone}`"
      :data-testid="`${name}-found`"
    >
      <span class="results-reveal-card">
        <PhWarningCircle v-if="revealTone === 'warning'" :size="28" weight="fill" />
        <PhCheckCircle v-else :size="28" weight="fill" />
        <span class="results-reveal-text">{{ revealText }}</span>
      </span>
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { PhCheckCircle, PhSpinner, PhWarningCircle } from '@phosphor-icons/vue'
import { resultsReveal } from '@/utils/resultsReveal'

const props = withDefaults(
  defineProps<{
    // The request is waited for
    pending?: boolean
    pendingText?: string | null
    // The request was answered: its line shows, then fades
    revealing?: boolean
    revealText?: string | null
    revealTone?: 'success' | 'warning'
    // How long the line stays readable before it fades (default: the shared holdMs)
    holdMs?: number | null
    name?: string
    // The wheel or icon and its line sit on a card of their own, readable over any content
    backdrop?: boolean
  }>(),
  {
    pending: false,
    pendingText: null,
    revealing: false,
    revealText: null,
    revealTone: 'success',
    holdMs: null,
    name: 'results-reveal',
    backdrop: false,
  },
)

const isPending = computed(() => props.pending)
// The wheel comes first: what is still waited for is not revealed
const isRevealing = computed(() => props.revealing && !props.pending)
const isBusy = computed(() => isPending.value || isRevealing.value)
// The line that is on screen, for the live region
const announcedText = computed(() =>
  isPending.value ? (props.pendingText ?? '') : isRevealing.value ? (props.revealText ?? '') : '',
)
</script>

<style scoped>
.results-reveal {
  position: relative;
}

/* The wrapper adds no box: the content lays out as if it were the root's own */
.results-reveal-content {
  display: contents;
}

.results-reveal-pending :deep(.results-reveal-target) {
  opacity: 0.35;
  pointer-events: none;
  filter: grayscale(1);
}

.results-reveal-revealing :deep(.results-reveal-target) {
  pointer-events: none;
  animation: results-reveal-unveil var(--results-reveal-fade) ease-out var(--results-reveal-hold)
    both;
}

.results-reveal-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.results-reveal-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 0 1rem;
  color: var(--status-progress);
  pointer-events: none;
}

/* Over the wheel's colour, which comes first */
.results-reveal-overlay.results-reveal-found {
  animation: results-reveal-fade var(--results-reveal-fade) ease-in var(--results-reveal-hold) both;
}

.results-reveal-overlay.results-reveal-success {
  color: var(--status-success);
}

.results-reveal-overlay.results-reveal-warning {
  color: var(--status-warning);
}

.results-reveal-card {
  display: contents;
}

/* Over dense content: a card with the panel colour (the line fades with it) */
.results-reveal-backdrop .results-reveal-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.4rem;
  max-width: min(32rem, 100%);
  padding: 0.9rem 1.4rem;
  border: 1px solid #2a2a2a;
  border-radius: 12px;
  background: rgba(23, 23, 23, 0.94);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45);
}

.results-reveal-backdrop .results-reveal-text {
  color: #f0f0f0;
}

/* The line's element is always there, as the book search has it: empty, it takes no room */
.results-reveal-text:empty {
  display: none;
}

/* Over Library Import's rows, whose own positioned parts would otherwise paint over the card */
.results-reveal-backdrop .results-reveal-overlay {
  z-index: 1;
}

.results-reveal-text {
  font-size: 0.8rem;
  color: #ddd;
  text-align: center;
}

@keyframes results-reveal-unveil {
  from {
    opacity: 0.35;
    filter: grayscale(1);
  }
  to {
    opacity: 1;
    filter: none;
  }
}

@keyframes results-reveal-fade {
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
  }
}

/* No fade with reduced motion: the line says what was answered for the same time, then goes */
@media (prefers-reduced-motion: reduce) {
  .results-reveal-revealing :deep(.results-reveal-target),
  .results-reveal-overlay.results-reveal-found {
    animation: none;
  }
}
</style>
