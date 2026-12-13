/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import type { RouteLocationRaw } from 'vue-router'
import type { JobEntry } from '@/stores/jobs'

// The items of a header menu (the bell, the jobs cog)
export interface HeaderMenuItem {
  id: string
  title: string
  message: string
  icon?: string
  timestamp?: string
  // Running: no dismiss button, unless dismissible says otherwise
  active?: boolean
  dismissible?: boolean
  // A spinning wheel instead of the icon, while the item is pending
  spinner?: boolean
  progress?: number
  showProgressPercentage?: boolean
  indeterminate?: boolean
  // Where clicking the title leads (the page the item was started from)
  to?: RouteLocationRaw
  // A small tag under the title (where a scan comes from), part of the item's accessible name
  tag?: string
  testId?: string
  // The job the item is of: it gets the job's state bar, and its reveal when it changes state
  job?: JobEntry
  // Left out of the unread count (a scan whose results the server lost: not news): listed, never
  // counted
  countsAsUnread?: boolean
  // What reading it records, when its id and title are not enough (a job that goes stale)
  readKey?: string
}

// Items listed under a header (the jobs by phase)
export interface HeaderMenuSection {
  id: string
  label: string
  items: HeaderMenuItem[]
}
