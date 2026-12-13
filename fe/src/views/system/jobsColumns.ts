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
import type { JobEntry } from '@/stores/jobs'
import type { DataGridColumn } from '@/components/ui/list-page/DataGrid.vue'

function fullTime(timestamp?: string): string | undefined {
  return timestamp ? new Date(timestamp).toLocaleString() : undefined
}

export const jobColumns: DataGridColumn[] = [
  // An icon button: its text is its name and its tooltip
  {
    key: 'action',
    label: 'Action',
    labelHidden: true,
    width: '3rem',
    mobile: { column: '1 / -1', row: 3 },
  },
  { key: 'title', label: 'Job', width: 'minmax(0, 1.5fr)', mobile: { column: '1', row: 1 } },
  {
    key: 'description',
    label: 'Description',
    width: 'minmax(0, 2fr)',
    block: true,
    title: (jobEntry: JobEntry) => jobEntry.description,
    mobile: { column: '1 / -1', row: 2 },
  },
  {
    key: 'details',
    label: 'Details',
    // The widest column: it holds the outcome and the reason a job failed
    width: 'minmax(0, 4fr)',
    field: 'message',
    block: true,
    title: (jobEntry: JobEntry) => jobEntry.message,
    mobile: { column: '1 / -1', row: 5 },
  },
  {
    key: 'source',
    label: 'Source',
    // Its tag, "Another browser" at the widest
    width: '8rem',
    mobile: { column: '2', row: 4, align: 'end' },
  },
  // The full date and time as the tooltip: another day's time is longer than the column
  {
    key: 'started',
    label: 'Started',
    width: '6rem',
    title: (jobEntry: JobEntry) => fullTime(jobEntry.startedAt),
    mobile: 'hidden',
  },
  {
    key: 'finished',
    label: 'Finished',
    width: '6rem',
    title: (jobEntry: JobEntry) => fullTime(jobEntry.finishedAt),
    mobile: 'hidden',
  },
  {
    key: 'duration',
    label: 'Duration',
    width: '5rem',
    mobile: { column: '1', row: 4 },
  },
  {
    key: 'actions',
    label: '',
    width: '40px',
    align: 'center',
    mobile: { column: '2', row: 1, align: 'end' },
  },
]
