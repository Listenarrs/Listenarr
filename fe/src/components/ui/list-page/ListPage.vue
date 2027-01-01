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
<!-- A list page (Activity, Jobs, ...): its title, a filter box and its buttons, then the list -->
<template>
  <div class="list-page">
    <div class="page-header">
      <h1>
        <component :is="icon" />
        {{ title }}
      </h1>
      <div class="list-page-actions">
        <div class="filter-input-wrapper">
          <PhMagnifyingGlass class="filter-icon" />
          <input
            v-model="filter"
            type="text"
            class="filter-input"
            :placeholder="filterPlaceholder"
            :aria-label="filterLabel"
          />
          <button
            v-if="filter"
            class="filter-clear"
            title="Clear filter"
            aria-label="Clear filter"
            @click="filter = ''"
          >
            <PhX />
          </button>
        </div>
        <slot name="actions" />
      </div>
    </div>

    <slot />
  </div>
</template>

<script setup lang="ts">
import type { Component } from 'vue'
import { PhMagnifyingGlass, PhX } from '@phosphor-icons/vue'

defineProps<{
  title: string
  icon: Component
  filterPlaceholder: string
  filterLabel: string
}>()

const filter = defineModel<string>('filter', { required: true })
</script>

<style>
.list-page {
  padding: 1em;
}

.list-page .page-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.75rem;
  flex-wrap: wrap;
  gap: 0.75rem;
}

.list-page .page-header h1 {
  margin: 0;
  color: white;
  font-size: 2rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 500;
}

.list-page .page-header h1 svg {
  width: 32px;
  height: 32px;
}

.list-page-actions {
  display: flex;
  gap: 0.75rem;
  align-items: center;
}

.list-page .filter-input-wrapper {
  position: relative;
  display: flex;
  align-items: center;
}

.list-page .filter-icon {
  position: absolute;
  left: 0.75rem;
  color: #868e96;
  width: 16px;
  height: 16px;
  pointer-events: none;
}

.list-page .filter-input {
  background: #2a2a2a;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 6px;
  color: #fff;
  padding: 0.5rem 2rem 0.5rem 2.25rem;
  font-size: 0.875rem;
  width: 220px;
  height: var(--control-height, 40px);
  box-sizing: border-box;
  transition:
    border-color 0.2s,
    box-shadow 0.2s;
}

.list-page .filter-input::placeholder {
  color: #868e96;
}

.list-page .filter-input:focus {
  outline: none;
  border-color: #4dabf7;
  box-shadow: 0 0 0 2px rgba(77, 171, 247, 0.15);
}

.list-page .filter-clear {
  position: absolute;
  right: 0.5rem;
  background: none;
  border: none;
  color: #868e96;
  cursor: pointer;
  padding: 0.25rem;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: color 0.2s;
}

.list-page .filter-clear:hover {
  color: #fa5252;
  background: rgba(250, 82, 82, 0.15);
}

.list-page .filter-clear svg {
  width: 14px;
  height: 14px;
}

@media (max-width: 768px) {
  .list-page .page-header {
    flex-direction: column;
    align-items: flex-start;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }

  .list-page-actions {
    width: 100%;
    flex-wrap: wrap;
  }

  .list-page .filter-input-wrapper {
    flex: 1;
    min-width: 0;
  }

  .list-page .filter-input {
    width: 100%;
  }
}
</style>
