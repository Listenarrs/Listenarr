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
namespace Listenarr.Application.Audiobooks.Jobs
{
    // Listing the held jobs, apart from the main file: the queue's own file is near the size limit
    public partial class UnmatchedScanQueueService
    {
        public IReadOnlyList<UnmatchedScanJobListing> ListJobs()
        {
            // Purged first, as on any access: an expired job is a record, and records are not listed
            PurgeExpired();
            var listed = new List<(long Sequence, UnmatchedScanJobListing Listing)>();
            // Under the gate, as a start, a stop or a drop: a job being made is either listed whole or not
            // at all. Not one instant: the worker's transitions take only the job's lock, so one may land
            // between two rows (or between a row and its blockedBy, read again from the other jobs), and
            // the page's next question corrects it. Each job is read once with Snapshot()
            // (gate, then the job's lock: the declared order), never field by field
            lock (_enqueueGate)
            {
                foreach (var unmatchedScanJob in _jobs.Values)
                {
                    var snapshot = unmatchedScanJob.Snapshot();
                    listed.Add((unmatchedScanJob.Sequence, new UnmatchedScanJobListing(
                        snapshot.JobExternalId,
                        unmatchedScanJob.RootFolderPath,
                        snapshot.Status,
                        snapshot.EnqueuedAt,
                        snapshot.CompletedAt,
                        snapshot.ExpiresAt,
                        snapshot.Status == UnmatchedScanStatus.Completed ? snapshot.Results?.Count ?? 0 : null,
                        // As the status answer tells it: a failure always has a reason the page can explain
                        snapshot.Status == UnmatchedScanStatus.Failed
                            ? snapshot.ErrorReason ?? UnmatchedScanFailureReason.ScanFailed
                            : null,
                        // Only while it waits behind another active job
                        snapshot.Status == UnmatchedScanStatus.Queued ? FindBlockerAhead(unmatchedScanJob) : null,
                        snapshot.Actors,
                        snapshot.LatestEventId)));
                }
            }

            // The clock may stand still between two starts: the order the queue took them in decides
            return listed
                .OrderByDescending(entry => entry.Listing.EnqueuedAt)
                .ThenByDescending(entry => entry.Sequence)
                .Select(entry => entry.Listing)
                .ToList();
        }
    }
}
