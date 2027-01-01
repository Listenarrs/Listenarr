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
    // The retention of the held jobs, apart from the main file: the queue's own file is near the size limit
    public partial class UnmatchedScanQueueService
    {
        // Run on every access and by the expiry timer (PurgeWhenDueAsync), not only when a scan starts:
        // otherwise the last scans' results would stay in memory for good once nobody scans again
        private void PurgeExpired()
        {
            var now = UtcNow;
            lock (_enqueueGate) _records.Purge(now);

            foreach (var (unmatchedScanJobId, unmatchedScanJob) in _jobs)
            {
                UnmatchedScanJobRecord record;
                // Under the job's lock: never while UpdateJob or Cancel is finalising it
                lock (unmatchedScanJob)
                {
                    if (unmatchedScanJob.ExpiresAt is not { } expiresAt || expiresAt > now) continue;
                    record = DroppedRecord(unmatchedScanJob, now);
                }

                Forget(unmatchedScanJob, record);
                _lastJobByPath.TryRemove(KeyValuePair.Create(unmatchedScanJob.RootFolderPath, unmatchedScanJobId));
            }
        }

        // What the purge and the cap leave of an ended job. Told as Expired only when it had completed:
        // a failed or canceled job keeps its own end. Called under the job's lock
        private static UnmatchedScanJobRecord DroppedRecord(UnmatchedScanJob unmatchedScanJob, DateTime now) =>
            new(
                unmatchedScanJob.Status == UnmatchedScanStatus.Completed
                    ? UnmatchedScanStatus.Expired
                    : unmatchedScanJob.Status,
                null,
                unmatchedScanJob.ErrorReason,
                now);

        // The cap of MaxEndedJobs, checked when a job is about to be made (the only way the held jobs
        // grow): the oldest ended jobs beyond it are dropped exactly as the purge drops them. A job
        // that is queued or running is never dropped, whatever its age
        private void DropEndedJobsBeyondCap()
        {
            var ended = new List<(UnmatchedScanJob Job, DateTime CompletedAt)>();
            foreach (var unmatchedScanJob in _jobs.Values)
            {
                lock (unmatchedScanJob)
                {
                    if (!UnmatchedScanStatus.IsActive(unmatchedScanJob.Status) && unmatchedScanJob.CompletedAt is { } completedAt)
                        ended.Add((unmatchedScanJob, completedAt));
                }
            }

            if (ended.Count <= MaxEndedJobs) return;
            var now = UtcNow;
            foreach (var (unmatchedScanJob, _) in ended
                         .OrderBy(endedJob => endedJob.CompletedAt)
                         .ThenBy(endedJob => endedJob.Job.Sequence)
                         .Take(ended.Count - MaxEndedJobs))
            {
                UnmatchedScanJobRecord record;
                lock (unmatchedScanJob) record = DroppedRecord(unmatchedScanJob, now);
                Forget(unmatchedScanJob, record);
                _lastJobByPath.TryRemove(KeyValuePair.Create(unmatchedScanJob.RootFolderPath, unmatchedScanJob.Id));
            }
        }

        // Removes a job and its external id, and records what became of it, in one step under the gate:
        // a reader that no longer finds the job finds its record. Runs outside the job's lock (the gate
        // comes before it). A job already removed by another path (the purge and a newer scan at once)
        // keeps the record of the first
        private void Forget(UnmatchedScanJob unmatchedScanJob, UnmatchedScanJobRecord record)
        {
            lock (_enqueueGate)
            {
                if (!_jobs.TryRemove(KeyValuePair.Create(unmatchedScanJob.Id, unmatchedScanJob))) return;
                _jobIdByJobExternalId.TryRemove(
                    KeyValuePair.Create(unmatchedScanJob.JobExternalId, unmatchedScanJob.Id));
                List<Guid> joinedIds;
                List<Guid> failedJoinedIds;
                // Told in the same step as the record, so what the announcer tells is what a status
                // answers. Only a drop the page can't see coming: a failed or canceled job's end was announced.
                // The server made the change itself, so the event has no triggeredBy
                var announceDrop = record.Status is UnmatchedScanStatus.Replaced or UnmatchedScanStatus.Expired;
                lock (unmatchedScanJob)
                {
                    // What it became is announced with how it ended: the drop replaces its state, and a page
                    // that never saw the end has no other place to learn it from
                    var end = announceDrop ? EndOf(unmatchedScanJob) : null;
                    if (announceDrop)
                        AnnounceChange(
                            unmatchedScanJob,
                            new UnmatchedScanJobChange(unmatchedScanJob.JobExternalId, record.Status, record.ReplacedBy, End: end),
                            null);
                    joinedIds = unmatchedScanJob.JoinedIdsLocked();
                    failedJoinedIds = unmatchedScanJob.FailedJoinedIdsLocked();
                    record = record with
                    {
                        Actors = unmatchedScanJob.ActorsLocked(),
                        LatestEventId = unmatchedScanJob.LatestEventId,
                        End = end,
                        JoinedIds = [.. joinedIds, .. failedJoinedIds],
                    };
                }

                _records.Add(unmatchedScanJob.JobExternalId, record);
                // Each joined id gets the same record, naming the scan whose end it is: the id keeps answering what
                // became of the scan it joined. They have a store of their own (see UnmatchedScanJobRecords), so they never push out a job's record
                foreach (var joinedId in joinedIds)
                {
                    _jobIdByJobExternalId.TryRemove(KeyValuePair.Create(joinedId, unmatchedScanJob.Id));
                    _records.AddJoined(joinedId, record with { ScanJobExternalId = unmatchedScanJob.JobExternalId, JoinedIds = null });
                }

                // A failed joined id already has its record (Failed, with its reason): it keeps both and follows the scan from
                // now on, with its actors and latest event
                foreach (var failedId in failedJoinedIds)
                {
                    // Off the lookups since it failed: removed again so no mapping of it can outlive the job
                    _jobIdByJobExternalId.TryRemove(KeyValuePair.Create(failedId, unmatchedScanJob.Id));
                    _records.FollowScan(failedId, record.Actors, record.LatestEventId);
                }
            }
        }

        // How an ended job ended, as its end event told it. Called under the job's lock
        private static UnmatchedScanEnd EndOf(UnmatchedScanJob unmatchedScanJob)
        {
            var completed = unmatchedScanJob.Status == UnmatchedScanStatus.Completed;
            return new UnmatchedScanEnd(
                unmatchedScanJob.Status,
                unmatchedScanJob.CompletedAt,
                completed ? unmatchedScanJob.Results?.Count ?? 0 : null,
                completed ? unmatchedScanJob.Warnings.Count : null,
                unmatchedScanJob.Status == UnmatchedScanStatus.Failed ? unmatchedScanJob.ErrorReason : null,
                // Read before the drop's own event, which is the server's and so resets who changed it last
                unmatchedScanJob.LastChangeBy);
        }

        private bool TryResolve(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob)
        {
            unmatchedScanJob = null;
            return _jobIdByJobExternalId.TryGetValue(jobExternalId, out var unmatchedScanJobId)
                && _jobs.TryGetValue(unmatchedScanJobId, out unmatchedScanJob);
        }
    }
}
