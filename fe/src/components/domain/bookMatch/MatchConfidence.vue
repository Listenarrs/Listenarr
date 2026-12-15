<template>
  <span class="match-confidence-detail" data-testid="find-match-confidence" :title="details">
    {{ label }}: {{ formatMatchConfidence(assessment.confidence)
    }}<template v-if="showDuration">
      · {{ formatAudioDuration(assessment.catalogueDurationSeconds) }}</template
    >
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  formatAudioDuration,
  formatDurationDifference,
  formatMatchConfidence,
} from '@/utils/matching/confidence'

const props = withDefaults(
  defineProps<{
    assessment: {
      confidence: number
      catalogueDurationSeconds?: number
      durationDifferenceSeconds?: number
      reasons: readonly string[]
    }
    referenceDurationSeconds?: number
    referenceLabel?: string
    label?: string
    showDuration?: boolean
  }>(),
  { referenceLabel: 'Reference audio', label: 'Confidence', showDuration: true },
)
const details = computed(() =>
  [
    'Ranking score, not a probability or proof of edition identity.',
    `${props.referenceLabel}: ${formatAudioDuration(props.referenceDurationSeconds)}`,
    `Catalogue: ${formatAudioDuration(props.assessment.catalogueDurationSeconds)}`,
    `Difference: ${formatDurationDifference(props.assessment.durationDifferenceSeconds)}`,
    ...props.assessment.reasons,
  ].join('\n'),
)
</script>

<style scoped>
.match-confidence-detail {
  display: block;
  margin-top: 0.3rem;
  font-size: 0.75rem;
  color: #e6bd55;
}
</style>
