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
  <Modal :visible="true" size="lg" @close="emit('close')">
    <template #header>
      <ModalHeader :title="`Find Match — ${item.folderName}`" @close="emit('close')" />
    </template>
    <ModalBody ref="bodyRef" :style="roomStyle">
      <NoticeBox class="find-match-info">
        <template #icon><PhInfo /></template>
        <p>Find the right Audible record for this book.</p>
        <p data-testid="find-match-info-asin">
          A filled ASIN is searched on its own: the title and author are left out of that search.
        </p>
      </NoticeBox>

      <section v-if="lastSelected" class="previous-match" data-testid="previous-match">
        <p>Previously selected audiobook:</p>
        <FindMatchResults :search-results="[lastSelected]" @select="reuseMatch" />
        <p>For chapters or parts of the same book that appeared in separate rows.</p>
        <p v-if="!canReuseMatch">This result needs an ASIN to reuse the same audiobook.</p>
        <button
          type="button"
          class="btn btn-secondary"
          data-testid="reuse-match"
          :disabled="!canReuseMatch"
          @click="reuseMatch"
        >
          Use the same audiobook
        </button>
      </section>

      <section
        v-if="item.matchSuggestions?.length"
        class="automatic-suggestions"
        data-testid="import-ranked-candidates"
      >
        <h3>Ranked edition suggestions</h3>
        <p>
          Scanned audio: {{ formatAudioDuration(item.detectedDurationSeconds) }}. Confidence is a
          ranking score, not proof of an edition match. Review close or incomplete results before
          choosing.
        </p>
        <button
          v-for="(suggestion, index) in item.matchSuggestions"
          :key="`${suggestion.result.region}:${suggestion.result.asin}:${index}`"
          type="button"
          class="ranked-suggestion"
          :disabled="!bookMatch || isSearching"
          @click="pickSuggestion(suggestion.result)"
          data-testid="import-ranked-candidate"
        >
          <strong>{{ index + 1 }}. {{ suggestion.result.title }}</strong>
          <span v-if="suggestion.result.subtitle">{{ suggestion.result.subtitle }}</span>
          <span
            >{{ formatMatchConfidence(suggestion.confidence) }} ·
            {{ formatAudioDuration(suggestion.catalogueDurationSeconds) }} · Difference:
            {{ formatDurationDifference(suggestion.durationDifferenceSeconds) }} ·
            {{ suggestion.result.asin }}</span
          >
          <span v-if="suggestion.reasons.length">{{ suggestion.reasons.join('; ') }}</span>
          <span
            >{{
              suggestion.result.narrators
                ?.map((narrator) => narrator.name)
                .filter(Boolean)
                .join(', ') ||
              suggestion.result.narrator ||
              'Narrator unavailable'
            }}
            · {{ suggestion.result.language || 'Language unavailable' }}</span
          >
        </button>
      </section>

      <BookMatchCard
        v-if="bookMatch"
        v-model:book-match="bookMatch"
        :other-book-title="otherBookTitle"
        :configured-region="configuredRegion"
        :book="book"
        :prepare-search-results="prepareManualResults"
        :should-search-on-mount="!item.matchSuggestions?.length"
        should-keep-results-room
        data-testid="find-match-card"
        @searching="onSearching"
      >
        <template #heading>{{ bookTitle }}</template>
        <template #result-details="{ result }">
          <MatchConfidence
            :assessment="assessBookCandidate(libraryImportReference(item), result)"
            :reference-duration-seconds="item.detectedDurationSeconds"
            reference-label="Scanned audio"
          />
        </template>
      </BookMatchCard>
    </ModalBody>
    <template #footer>
      <ModalFooter :showCancel="false">
        <template #left>
          <button type="button" class="btn cancel-button" @click="emit('close')">
            <PhX :size="16" />
            Cancel
          </button>
          <MatchLegend />
        </template>
        <template #default>
          <button
            type="button"
            class="btn btn-primary"
            data-testid="find-match-confirm"
            :disabled="!canConfirm"
            @click="confirm"
          >
            <PhCheckCircle :size="16" />
            Use this match
          </button>
        </template>
      </ModalFooter>
    </template>
  </Modal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref } from 'vue'
import { PhCheckCircle, PhInfo, PhX } from '@phosphor-icons/vue'
import { Modal, ModalBody, ModalFooter, ModalHeader } from '@/components/feedback'
import { useResultsRoomFit } from '@/composables/useResultsRoomFit'
import NoticeBox from '@/components/base/NoticeBox.vue'
import BookMatchCard from '@/components/domain/bookMatch/BookMatchCard.vue'
import FindMatchResults from '@/components/domain/bookMatch/FindMatchResults.vue'
import MatchLegend from '@/components/domain/bookMatch/MatchLegend.vue'
import MatchConfidence from '@/components/domain/bookMatch/MatchConfidence.vue'
import { assessBookCandidate } from '@/utils/matching/bookMatching'
import { libraryImportReference } from '@/utils/matching/references'
import { prepareSearchMatches } from '@/services/matchingCandidates'
import { useLibraryImportStore, type LibraryImportItem } from '@/stores/libraryImport'
import {
  buildLibraryImportInitialAuthor,
  buildLibraryImportInitialQuery,
} from '@/utils/libraryImportSearch'
import { ASIN_PATTERN } from '@/services/audiobookSearch'
import {
  hasAsinChanged,
  isResultOfRecord,
  libraryBookHolding,
  libraryBooksByAsin,
  type LibraryBooksByAsin,
  createBookMatch,
  matchState,
  recordFromResult,
  SEARCH_CACHE,
  type BookMatch,
  type BookRecord,
  type SearchCache,
} from '@/utils/bookMatch'
import { apiService } from '@/services/api'
import { logger } from '@/utils/logger'
import type { SearchResult } from '@/types'
import {
  formatAudioDuration,
  formatDurationDifference,
  formatMatchConfidence,
} from '@/utils/matching/confidence'

const props = defineProps<{ item: LibraryImportItem; lastSelected?: SearchResult | null }>()
const emit = defineEmits<{
  close: []
  select: [result: SearchResult]
}>()

const store = useLibraryImportStore()
// Import resolves existing books by ASIN; an unidentified result could create a duplicate.
const canReuseMatch = computed(() => !!props.lastSelected?.asin?.trim())
function prepareManualResults(results: SearchResult[], signal: AbortSignal) {
  return prepareSearchMatches(results, libraryImportReference(props.item), {
    region: bookMatch.value?.region || configuredRegion.value,
    signal,
  })
}
// The searches answered while this dialog is open (it is created each time it opens)
provide<SearchCache>(SEARCH_CACHE, new Map())
const configuredRegion = ref('')
// Built once the configured region is known: the card searches as soon as it shows
const bookMatch = ref<BookMatch | null>(null)
const isSearching = ref(false)
// Importing waits for a running search; counted once, however it ends (also when the modal closes)
let isSearchCounted = false

// The folder's match when it has one (read like New), else what its files say
const book = computed<BookRecord>(() => {
  const selectedMatch = props.item.selectedMatch
  if (selectedMatch) return recordFromResult(selectedMatch, selectedMatch.region ?? '')
  return { title: props.item.detectedTitle, authors: [props.item.detectedAuthor ?? ''] }
})

const bookTitle = computed(() => props.item.detectedTitle?.trim() || props.item.folderName)

// The card's results' room fitted to the dialog, so it doesn't scroll
const bodyRef = ref<InstanceType<typeof ModalBody> | null>(null)
const { roomStyle } = useResultsRoomFit(
  () => bodyRef.value?.$el as HTMLElement | undefined,
  () => !!bookMatch.value,
)

// A new record, looked up in its region (picked, or the one found for the ASIN); the one the
// folder already has is no change
const canConfirm = computed(
  () =>
    !!bookMatch.value &&
    !isSearching.value &&
    matchState(bookMatch.value) === 'matched' &&
    (hasAsinChanged(bookMatch.value) || isNewRecordWithoutAsin(bookMatch.value)),
)

// A record without an ASIN (a source other than Audible), picked: a new match unless it is the
// folder's current one
function isNewRecordWithoutAsin({ pickedSearchResult }: BookMatch): boolean {
  if (!pickedSearchResult || pickedSearchResult.asin) return false
  const current = props.item.selectedMatch
  return !current || !!current.asin || current.id !== pickedSearchResult.id
}

// The library's books when the dialog opened
let booksByAsin: LibraryBooksByAsin = new Map()

async function readLibrary() {
  try {
    booksByAsin = libraryBooksByAsin(await apiService.getLibrary())
  } catch (e) {
    // Find Match still works: the import itself goes to the book holding a record
    logger.warn('Find Match: the library could not be read', e)
  }
}

// What holds a result's record, if anything: a record goes on one book. A book with files, or
// another folder matched to it. A book without files stays out: importing this folder is how a
// wanted book gets its files. The folder's own match is never taken
function otherBookTitle(searchResult: SearchResult): string | null {
  if (!searchResult.asin || isResultOfRecord(searchResult, bookMatch.value?.currentRecordKey))
    return null
  const libraryBook = libraryBookHolding(searchResult, booksByAsin, (book) => !!book.fileCount)
  if (libraryBook) return libraryBook.title
  const otherFolder = Object.values(store.items).find(
    ({ id, selectedMatch }) =>
      id !== props.item.id &&
      !!selectedMatch?.asin &&
      isResultOfRecord(searchResult, { asin: selectedMatch.asin, region: selectedMatch.region }),
  )
  return otherFolder ? otherFolder.detectedTitle?.trim() || otherFolder.folderName : null
}

onMounted(async () => {
  const [region] = await Promise.all([store.configuredRegion(), readLibrary()])
  configuredRegion.value = region
  const selectedMatch = props.item.selectedMatch
  // Always the same search, from the folder's scan, whatever match the folder has (it stays its
  // current record, tagged Current): the scan's ASIN, else its title and author, in the configured
  // region. The user can pick another region, which the match keeps
  const scanAsin = props.item.detectedAsin?.trim() ?? ''
  // The scan's ASIN in the ASIN field, searched as one ("No record for … in Audible France" when
  // the region doesn't sell it), its title and author ready for a search without it. A value the
  // scan took for an ASIN but isn't one stays a title, so the card never opens on "Not an ASIN"
  const isScanAsin = ASIN_PATTERN.test(scanAsin)
  const scanWithoutAsin = { ...props.item, detectedAsin: undefined }
  bookMatch.value = createBookMatch(
    {
      asin: isScanAsin ? scanAsin : '',
      region: configuredRegion.value,
      // Title: filename stem (when more specific than folder) → folderName
      query: buildLibraryImportInitialQuery(isScanAsin ? scanWithoutAsin : props.item),
      author: buildLibraryImportInitialAuthor(isScanAsin ? scanWithoutAsin : props.item),
    },
    { asin: selectedMatch?.asin ?? '', region: selectedMatch?.region ?? '' },
  )
})

function onSearching(isSearchRunning: boolean) {
  isSearching.value = isSearchRunning
  if (isSearchRunning && !isSearchCounted) {
    isSearchCounted = true
    store.findMatchSearchStarted()
  } else if (!isSearchRunning && isSearchCounted) {
    isSearchCounted = false
    store.findMatchSearchEnded()
  }
}

function confirm() {
  if (!bookMatch.value?.pickedSearchResult || !canConfirm.value) return
  emit('select', bookMatch.value.pickedSearchResult)
  emit('close')
}

function reuseMatch() {
  if (!props.lastSelected || !canReuseMatch.value) return
  emit('select', props.lastSelected)
  emit('close')
}

function pickSuggestion(result: SearchResult) {
  if (!bookMatch.value || isSearching.value) return
  bookMatch.value.pickedSearchResult = result
  bookMatch.value.asinError = null
}

onBeforeUnmount(() => onSearching(false))
</script>

<style scoped>
.automatic-suggestions {
  margin-bottom: 1rem;
  color: #eee;
}
.automatic-suggestions p {
  font-size: 0.8rem;
  color: #aaa;
}
.ranked-suggestion {
  display: flex;
  flex-direction: column;
  width: 100%;
  gap: 0.3rem;
  text-align: left;
  margin-top: 0.4rem;
  padding: 0.65rem;
  border: 1px solid #444;
  background: #252525;
  color: #eee;
  border-radius: 5px;
  cursor: pointer;
}
.ranked-suggestion span {
  font-size: 0.8rem;
  color: #bbb;
}
.find-match-info {
  margin-bottom: 0.75rem;
}

.previous-match {
  margin-bottom: 1rem;
  color: #ccc;
}
</style>
