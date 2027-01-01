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
using Listenarr.Application.Common;
using Listenarr.Application.Realtime.JobEvents;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Audiobooks.Jobs
{
    // The SignalR event names of an unmatched scan (the front end subscribes to these names)
    public static class UnmatchedScanEventNames
    {
        // Every change of a scan the page can't see coming: made, taken by the worker, replaced, expired, acknowledged
        public const string JobChanged = "UnmatchedScanJobChanged";
        // A scan's end: completed, failed or canceled
        public const string Complete = "UnmatchedScanComplete";
    }

    // The events of the queue, apart from the main file: each change of a job is queued as a job event at
    // the point where it happens (under the gate and the job's lock), and nothing else sends them
    public partial class UnmatchedScanQueueService : IJobEventSentObserver
    {
        public string JobType => JobEventTypes.UnmatchedScan;

        public UnmatchedScanAcknowledgement Acknowledge(Guid jobExternalId, JobEventOrigin origin)
        {
            PurgeExpired();
            // Under the gate, as a stop: the job is either seen whole or not at all
            lock (_enqueueGate)
            {
                if (!TryResolve(jobExternalId, out var unmatchedScanJob) || unmatchedScanJob == null)
                    return _records.TryGet(jobExternalId, out _)
                        ? UnmatchedScanAcknowledgement.NotWaiting
                        : UnmatchedScanAcknowledgement.UnknownJob;
                lock (unmatchedScanJob)
                {
                    if (!UnmatchedScanStatus.IsActive(unmatchedScanJob.Status)) return UnmatchedScanAcknowledgement.NotWaiting;
                    // The first answer stands, from whichever browser or tab gave it
                    if (unmatchedScanJob.AcknowledgedBy != null) return UnmatchedScanAcknowledgement.AlreadyRecorded;
                    unmatchedScanJob.AcknowledgedBy = origin;
                    AnnounceChange(
                        unmatchedScanJob,
                        new UnmatchedScanJobChange(
                            unmatchedScanJob.JobExternalId,
                            unmatchedScanJob.Status,
                            RootFolderPath: unmatchedScanJob.RootFolderPath,
                            StartedAt: unmatchedScanJob.EnqueuedAt),
                        origin);
                    return UnmatchedScanAcknowledgement.Recorded;
                }
            }
        }

        // Once an event reached SignalR it is the scan's latest event id (a job already dropped keeps it in its
        // record). Only forward: events are sent in id order, but a late observer must not move it back
        public void OnSent(JobEvent jobEvent)
        {
            if (jobEvent.JobExternalId is not { } jobExternalId) return;
            if (TryResolve(jobExternalId, out var unmatchedScanJob) && unmatchedScanJob != null)
            {
                lock (unmatchedScanJob)
                {
                    // The job was found before its lock was taken: a drop in between has already copied the latest
                    // event id into the scan's record, so this one goes there instead (below)
                    if (IsHeld(unmatchedScanJob))
                    {
                        if (unmatchedScanJob.LatestEventId is not { } known || known.CompareTo(jobEvent.EventId) < 0)
                            unmatchedScanJob.LatestEventId = jobEvent.EventId;
                        return;
                    }
                }
            }

            lock (_enqueueGate) _records.SetLatestEventId(jobExternalId, jobEvent.EventId);
        }

        // The drop takes the job out of _jobs before it copies the job's latest event id, so a job missing there under
        // its own lock has been, or is being, copied to its record
        private bool IsHeld(UnmatchedScanJob unmatchedScanJob) =>
            _jobs.TryGetValue(unmatchedScanJob.Id, out var held) && ReferenceEquals(held, unmatchedScanJob);

        // A change of the job the page can't see coming (see UnmatchedScanJobChange). Called under the job's lock
        private void AnnounceChange(UnmatchedScanJob unmatchedScanJob, UnmatchedScanJobChange change, JobEventOrigin? triggeredBy) =>
            Announce(unmatchedScanJob, UnmatchedScanEventNames.JobChanged, triggeredBy, ChangePayload(change));

        // The worker taking a queued job. A scan that waited behind another is settled automatically when
        // nobody answered "Queue my scan" by now
        private void AnnounceTaken(UnmatchedScanJob unmatchedScanJob)
        {
            var payload = ChangePayload(new UnmatchedScanJobChange(
                unmatchedScanJob.JobExternalId,
                UnmatchedScanStatus.Processing,
                RootFolderPath: unmatchedScanJob.RootFolderPath,
                StartedAt: unmatchedScanJob.EnqueuedAt));
            payload["settledAutomatically"] = unmatchedScanJob.WaitedBehindAnotherScan && unmatchedScanJob.AcknowledgedBy == null;
            Announce(unmatchedScanJob, UnmatchedScanEventNames.JobChanged, null, payload);
        }

        // The end of a scan: completed, failed (by the worker or the page) or canceled. Called under the job's lock,
        // after its status, error and results are set
        private void AnnounceEnded(UnmatchedScanJob unmatchedScanJob, JobEventOrigin? triggeredBy)
        {
            var payload = new Dictionary<string, object?> { ["status"] = unmatchedScanJob.Status, ["count"] = 0 };
            switch (unmatchedScanJob.Status)
            {
                case UnmatchedScanStatus.Completed:
                    payload["count"] = unmatchedScanJob.Results?.Count ?? 0;
                    payload["warningCount"] = unmatchedScanJob.Warnings.Count;
                    break;
                case UnmatchedScanStatus.Failed:
                    payload["error"] = UnmatchedScanPublicError.FromInternal(unmatchedScanJob.Error, unmatchedScanJob.ErrorReason);
                    payload["errorReason"] = unmatchedScanJob.ErrorReason;
                    break;
                default:
                    payload["canceled"] = true;
                    break;
            }

            Announce(unmatchedScanJob, UnmatchedScanEventNames.Complete, triggeredBy, payload);
        }

        // A change never fails because its event could not be queued: the job's state is the truth, and the
        // tabs resync from it
        private void Announce(UnmatchedScanJob unmatchedScanJob, string eventName, JobEventOrigin? triggeredBy, Dictionary<string, object?> payload)
        {
            try
            {
                unmatchedScanJob.LastChangeBy = triggeredBy;
                unmatchedScanJob.ActorsLocked().AddTo(payload);
                _jobEvents.Enqueue(JobEventTypes.UnmatchedScan, eventName, unmatchedScanJob.JobExternalId, triggeredBy, payload, unmatchedScanJob.Origin);
            }
            catch (Exception queueException) when (WorkerExceptionClassifier.IsNonFatal(queueException))
            {
                _logger.LogError(
                    queueException,
                    "The {EventName} event of unmatched scan job {JobId} could not be queued",
                    eventName,
                    unmatchedScanJob.Id);
            }
        }

        // Only the keys the change sets (a key set to null would reach the page as null, not as absent):
        // replacedBy for a replaced job, rootFolderPath and startedAt for a start, blockedBy for a start
        // queued behind another scan. blockedBy has the shape of the start answer's
        private static Dictionary<string, object?> ChangePayload(UnmatchedScanJobChange change)
        {
            var payload = new Dictionary<string, object?> { ["status"] = change.Status };
            if (change.ReplacedBy is { } replacedBy) payload["replacedBy"] = replacedBy;
            if (change.RootFolderPath is { } rootFolderPath) payload["rootFolderPath"] = rootFolderPath;
            if (change.StartedAt is { } startedAt) payload["startedAt"] = startedAt;
            if (change.End is { } end) payload["ended"] = end;
            if (change.BlockedBy is { } blockedBy)
                payload["blockedBy"] = new { rootFolderPath = blockedBy.RootFolderPath, startedAt = blockedBy.StartedAt, status = blockedBy.Status };
            return payload;
        }

        // A queue made without an event queue (a test that does not look at the events) discards them
        private sealed class DiscardingJobEventQueue : IJobEventQueue
        {
            public static readonly DiscardingJobEventQueue Instance = new();

            public long BootTimestamp => 0;

            public int EventReplayLimit => 0;

            public JobEvent Enqueue(
                string jobType,
                string eventName,
                Guid? jobExternalId,
                JobEventOrigin? triggeredBy,
                IReadOnlyDictionary<string, object?> payload,
                JobEventOrigin? origin = null) =>
                new(jobType, eventName, new JobEventId(0, 0), jobExternalId, triggeredBy, payload, origin);

            public JobEventId? LatestEventId(string jobType) => null;
        }
    }
}
