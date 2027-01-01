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
import { vi } from 'vitest'
import { reactive } from 'vue'
import type { JobEntry } from '@/stores/jobs'

// What the specs of the Jobs page replace the job log with, and the jobs they put in it

export const jobsStore = reactive({
  jobs: [] as JobEntry[],
  notificationJobs: [] as JobEntry[],
  get staleJobIds() {
    return this.jobs.filter((jobEntry) => jobEntry.stale).map((jobEntry) => jobEntry.id)
  },
  dismiss: vi.fn(),
  cancel: vi.fn(async () => undefined),
  clearStaleJobs: vi.fn(),
})

// The duration cell is what a re-rendered row runs again: counting its calls counts the re-renders
export const jobDisplayModule = async () => {
  const actual = await vi.importActual<typeof import('@/utils/jobDisplay')>('@/utils/jobDisplay')
  return { ...actual, jobDuration: vi.fn(actual.jobDuration) }
}

export function job(overrides: Partial<JobEntry> = {}): JobEntry {
  return {
    id: 'library-import-scan',
    kind: 'library-import-scan',
    title: 'Scanning Audiobooks A for unmatched files',
    description: 'Scan root dir: /media/audiobooks',
    message: 'Library Import · started at 10:40',
    status: 'running',
    active: true,
    startedAt: '2026-08-08T10:40:00Z',
    cancelable: true,
    stale: false,
    to: { name: 'library-import', query: { rootFolder: '7' } },
    action: {
      kind: 'follow',
      label: 'Follow job progress',
      to: { name: 'library-import', query: { rootFolder: '7' } },
    },
    icon: 'ph ph-folder-open',
    ...overrides,
  }
}
