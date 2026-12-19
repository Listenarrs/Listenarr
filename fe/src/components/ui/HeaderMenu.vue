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
  <!-- A header button and its dropdown list (the notification bell, the jobs cog) -->
  <div ref="rootRef" class="notification-wrapper" :data-testid="testId">
    <DefineItem v-slot="{ menuItem }">
      <li
        class="notification-item"
        :class="{ 'notification-item--revealing': !!lineOf(menuItem.id) }"
        :data-testid="menuItem.testId"
        :data-item-id="menuItem.id"
      >
        <div class="notif-icon">
          <PhSpinner v-if="menuItem.spinner" class="ph-spin" />
          <component :is="iconComponents[menuItem.id]" v-else-if="iconComponents[menuItem.id]" />
          <i v-else :class="menuItem.icon"></i>
        </div>
        <div class="notif-content">
          <!-- An item's title leads back to where it was started -->
          <RouterLink
            v-if="menuItem.to"
            :to="menuItem.to"
            class="notif-title notif-title-link"
            :aria-label="titleWithTag(menuItem.title, menuItem.tag)"
            @click="open = false"
            >{{ menuItem.title }}</RouterLink
          >
          <div v-else class="notif-title">{{ menuItem.title }}</div>
          <JobOriginTag v-if="menuItem.tag" :label="menuItem.tag" class="notif-origin-tag" />
          <div class="notif-message">{{ menuItem.message }}</div>
          <!-- A job's percentage is in its state bar below -->
          <ProgressBar
            v-if="menuItem.progress != null && !menuItem.job"
            :value="menuItem.progress"
            variant="activity"
            height="small"
            :show-percentage="menuItem.showProgressPercentage !== false"
            :show-size="false"
            :animating="menuItem.active === true && menuItem.indeterminate !== true"
            :indeterminate="menuItem.indeterminate === true"
          />
          <div v-if="menuItem.timestamp" class="notif-time">
            {{ formatTime(menuItem.timestamp) }}
          </div>
        </div>
        <div class="notif-actions">
          <button
            v-if="menuItem.dismissible ?? !menuItem.active"
            class="dismiss-btn"
            title="Dismiss"
            :aria-label="`Dismiss ${titleWithTag(menuItem.title, menuItem.tag)}`"
            @click.stop="emit('dismiss', menuItem.id)"
          >
            <PhX />
          </button>
        </div>
        <!-- A job: its state bar along the bottom of the item, and its reveal when it changed state
             in front of the user -->
        <div v-if="menuItem.job" class="notif-bar"><JobBar :job="menuItem.job" /></div>
        <div v-if="lineOf(menuItem.id)" class="notif-reveal">
          <JobChangeLine :text="lineOf(menuItem.id)!" />
        </div>
      </li>
    </DefineItem>
    <button
      class="nav-btn"
      :title="label"
      :aria-label="badgeLabel"
      aria-haspopup="true"
      :aria-expanded="open"
      @click="open = !open"
    >
      <component
        :is="icon"
        class="notification-inline-icon header-menu-icon"
        :class="{ 'ph-spin': iconSpinning }"
      />
      <span v-if="badgeCount > 0" class="notification-badge">{{ badgeCount }}</span>
    </button>
    <div
      v-if="open"
      class="notification-dropdown"
      :class="{ 'notification-dropdown--fixed': fixedWidth }"
      role="menu"
      :style="revealTimings"
    >
      <div class="dropdown-header">
        <strong>{{ label }}</strong>
        <button class="clear-btn" title="Clear" @click.stop="emit('clear')">Clear</button>
      </div>
      <ul class="notification-list">
        <template v-for="(section, sectionIndex) in shownSections" :key="section.id">
          <!-- A labelled section is a list of its own, named by its header -->
          <li v-if="section.label" class="notification-section">
            <div :id="`${menuId}-${sectionIndex}`" class="notification-section-header">
              {{ section.label }}
            </div>
            <ul class="notification-section-list" :aria-labelledby="`${menuId}-${sectionIndex}`">
              <ReuseItem
                v-for="menuItem in section.items"
                :key="menuItem.id"
                :menu-item="menuItem"
              />
            </ul>
          </li>
          <template v-else>
            <ReuseItem v-for="menuItem in section.items" :key="menuItem.id" :menu-item="menuItem" />
          </template>
        </template>
        <li v-if="allItems.length === 0" class="notification-empty">{{ emptyText }}</li>
      </ul>
      <div class="dropdown-footer">
        <RouterLink :to="footer.to" class="view-all-link" @click="open = false">{{
          footer.label
        }}</RouterLink>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch, type Component } from 'vue'
import { RouterLink, type RouteLocationRaw } from 'vue-router'
import { createReusableTemplate, useEventListener } from '@vueuse/core'
import { PhSpinner, PhX } from '@phosphor-icons/vue'
import { ProgressBar } from '@/components/base'
import { useMenuReadState } from '@/composables/useMenuReadState'
import JobOriginTag from '@/components/ui/JobOriginTag.vue'
import JobBar from '@/components/ui/JobBar.vue'
import JobChangeLine from '@/components/ui/JobChangeLine.vue'
import './headerMenuJobs.css'
import { useJobChangeReveal } from '@/composables/useJobChangeReveal'
import { resultsReveal } from '@/utils/resultsReveal'
import { iconComponent } from '@/components/ui/headerMenuIcons'
import { titleWithTag } from '@/utils/jobDisplay'
import type { HeaderMenuItem, HeaderMenuSection } from '@/types/headerMenu'

const props = defineProps<{
  label: string
  icon: Component
  // A flat list, or the same items under headers when sections are given
  items?: HeaderMenuItem[]
  sections?: HeaderMenuSection[]
  // Where the items read are kept for the browser session, one key per menu: the badge then counts
  // the items not read yet. Without one it counts every item listed (the bell, as it always did)
  readStorageKey?: string
  footer: { to: RouteLocationRaw; label: string }
  emptyText: string
  iconSpinning?: boolean
  testId?: string
  // The jobs menu: its dropdown has one width, whatever its items say, so a job changing state
  // never resizes it
  fixedWidth?: boolean
}>()

const emit = defineEmits<{
  (event: 'dismiss', menuItemId: string): void
  (event: 'clear'): void
}>()

const open = ref(false)
// One item's markup, in a flat list or under a section's header
const [DefineItem, ReuseItem] = createReusableTemplate<{ menuItem: HeaderMenuItem }>()
// Ties each section's list to its header, whichever menus are on the page
const menuId = useId()

const allItems = computed(() =>
  props.sections ? props.sections.flatMap((section) => section.items) : (props.items ?? []),
)

// The sections that have items; a flat list is one section without a header
const shownSections = computed(() =>
  props.sections
    ? props.sections.filter((section) => section.items.length > 0)
    : [{ id: 'all', label: '', items: props.items ?? [] }],
)

const rootRef = ref<HTMLElement | null>(null)

useEventListener(document, 'click', (event: MouseEvent) => {
  if (open.value && rootRef.value && !rootRef.value.contains(event.target as Node))
    open.value = false
})

// ─── Read items ──────────────────────────────────────────────────────────────
// What the list showed while open is read (see useMenuReadState), shared with every other user of
// its storage key (the Jobs page reads the cog's jobs)
const readState = props.readStorageKey ? useMenuReadState(props.readStorageKey) : null

const badgeCount = computed(() =>
  readState ? readState.unreadCount(allItems.value) : allItems.value.length,
)

const badgeLabel = computed(() => {
  if (badgeCount.value === 0) return props.label
  return readState
    ? `${props.label}, ${badgeCount.value} unread`
    : `${props.label}, ${badgeCount.value}`
})

// What the open list shows is read, including what arrives while it is open
watch(
  () => (open.value && readState ? readState.shownReadKeys(allItems.value) : null),
  (shown) => {
    if (shown !== null) readState?.markRead(allItems.value)
  },
)

// ─── Reveal ──────────────────────────────────────────────────────────────────
// A job item changing state while the user watches (the dropdown open, the tab visible) plays the
// reveal the Jobs page's rows play; none for what changed while it was closed, nor as it opens
const { lineOf } = useJobChangeReveal(
  () => allItems.value.flatMap((menuItem) => (menuItem.job ? [menuItem.job] : [])),
  () => open.value && typeof document !== 'undefined' && !document.hidden,
)
const revealTimings = computed(() => ({
  '--results-reveal-hold': `${resultsReveal.holdMs}ms`,
  '--results-reveal-fade': `${resultsReveal.fadeMs}ms`,
}))

// ─── Display ─────────────────────────────────────────────────────────────────

function formatTime(timestamp: string) {
  try {
    return new Date(timestamp).toLocaleString()
  } catch {
    return timestamp
  }
}

// Each item's icon component, worked out once per list rather than twice per item and render
const iconComponents = computed<Record<string, Component | null>>(() =>
  Object.fromEntries(allItems.value.map((menuItem) => [menuItem.id, iconComponent(menuItem.icon)])),
)
</script>

<style scoped>
.notification-wrapper {
  position: relative;
}

.nav-btn {
  background: none;
  border: none;
  color: #ccc;
  cursor: pointer;
  padding: 0.5rem;
  border-radius: 6px;
  position: relative;
  transition: background-color 0.2s;
}

.nav-btn:hover {
  background-color: #3a3a3a;
  color: white;
}

.notification-inline-icon {
  color: #c7cfd6;
  font-size: 20px;
  cursor: pointer;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.notification-inline-icon:hover {
  background-color: #3a3a3a;
  color: #fff;
}

.notification-badge {
  background-color: #f39c12;
  color: white;
  border-radius: 6px;
  padding: 0.1rem 0.3rem;
  font-size: 0.65rem;
  font-weight: 500;
  position: absolute;
  top: -2px;
  right: -2px;
  min-width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
}

.notification-dropdown {
  position: absolute;
  top: 48px;
  right: 0;
  background: #252525;
  border: 1px solid #3a3a3a;
  border-radius: 6px;
  min-width: 320px;
  max-width: 400px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.6);
  z-index: 1300;
  max-height: 400px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.dropdown-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  border-bottom: 1px solid #3a3a3a;
  background: #2a2a2a;
}

.dropdown-header strong {
  color: #fff;
  font-size: 14px;
  font-weight: 500;
}

.clear-btn {
  background: none;
  border: none;
  color: #ccc;
  font-size: 12px;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 6px;
  transition: background-color 0.2s;
}

.clear-btn:hover {
  background-color: #3a3a3a;
  color: #fff;
}

.notification-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 280px;
  overflow-y: auto;
}

.notification-section-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.notification-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid #333;
  transition: background-color 0.2s;
}

.notification-item:hover {
  background-color: #2a2a2a;
}

.notification-item:last-child {
  border-bottom: none;
}

.notif-icon {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #2196f3;
  font-size: 16px;
}

.notif-content {
  flex: 1;
  min-width: 0;
}

.notif-title {
  font-size: 13px;
  font-weight: 500;
  color: #fff;
  margin-bottom: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.notif-origin-tag {
  margin-bottom: 2px;
}

.notif-title-link {
  display: block;
  text-decoration: none;
}

.notif-title-link:hover {
  color: #2196f3;
  text-decoration: underline;
}

.notif-message {
  font-size: 12px;
  color: #ccc;
  line-height: 1.4;
  overflow: hidden;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.notif-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.dismiss-btn {
  background: none;
  border: none;
  color: #888;
  font-size: 12px;
  cursor: pointer;
  padding: 2px;
  border-radius: 6px;
  transition: all 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
}

.dismiss-btn:hover {
  background-color: #3a3a3a;
  color: #ccc;
}

.notif-time {
  font-size: 10px;
  color: #888;
  flex-shrink: 0;
}
</style>
<style scoped src="./headerMenuList.css"></style>
