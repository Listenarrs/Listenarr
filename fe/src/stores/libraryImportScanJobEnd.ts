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
import type { JobEventOrigin } from '@/services/jobEvents/jobEventTypes'
import type { ScanJob, ScanJobStatus } from '@/stores/libraryImportScanJobs'

const END_OF_SERVER: Record<string, NonNullable<ScanJob['endedAs']>> = {
  Completed: 'done',
  Failed: 'failed',
  Canceled: 'canceled',
}

const text = (value: unknown) => (typeof value === 'string' ? value : null)
const count = (value: unknown) => (typeof value === 'number' ? value : null)

// A scan the server drops (replaced by a newer scan of its folder, or expired) keeps how it ended: what
// this tab saw of its end, else the end the drop's event carries (a tab that never saw the end, or
// that resynced since). Called with the status the event brings, before the event changes the scan
export function keepEnd(
  job: ScanJob,
  status: ScanJobStatus | undefined,
  payload: Record<string, unknown>,
) {
  if (status !== 'replaced' && status !== 'expired') return
  if (job.status === 'done' || job.status === 'failed' || job.status === 'canceled') {
    job.endedAs = job.status
    return
  }
  const { ended } = payload
  const outcome =
    typeof ended === 'object' && ended !== null
      ? END_OF_SERVER[text((ended as Record<string, unknown>).status) ?? '']
      : undefined
  if (!outcome) return
  const end = ended as Record<string, unknown>
  job.endedAs = outcome
  job.finishedAt = text(end.completedAt) ?? job.finishedAt
  job.itemCount = count(end.count)
  job.warningCount = count(end.warningCount)
  job.errorReason = text(end.errorReason)
  job.lastChangeBy = (end.lastChangeBy as JobEventOrigin | null | undefined) ?? null
}
