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
using Listenarr.Application.Realtime.JobEvents;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Audiobooks.Jobs
{
    // The ways a job is stopped from outside: the user's cancel, and the page's fail
    public partial class UnmatchedScanQueueService
    {
        // What the page's fail leaves as the job's own error: it only marks the error as set, the answers
        // and the event say UnmatchedScanPublicError.StartUnansweredMessage for it, never this text
        private const string FailedByPageError = "The page reported that the start of this scan was never answered.";

        public string Cancel(Guid jobExternalId, JobEventOrigin? origin = null)
        {
            // Purged first, as on any access: an expired job can't be canceled, nor found
            PurgeExpired();
            return StopOrRecord(jobExternalId, UnmatchedScanStatus.Canceled, null, null, origin);
        }

        // Throws UnmatchedScanNotParticipantException for an active scan the origin neither started nor joined
        public string Fail(Guid jobExternalId, string reason, JobEventOrigin? origin = null)
        {
            PurgeExpired();
            return StopOrRecord(jobExternalId, UnmatchedScanStatus.Failed, FailedByPageError, reason, origin);
        }

        // A cancel and a fail are the same step with a different end: an active job is stopped, an ended
        // one answers its status, an id with a record answers the record, an id the server knows nothing
        // of is recorded (the start it was meant for is then refused)
        private string StopOrRecord(Guid jobExternalId, string status, string? error, string? errorReason, JobEventOrigin? origin)
        {
            UnmatchedScanJob? unmatchedScanJob;
            Task callbacks;
            // Under the gate, as a start: a start that creates the job meanwhile is either seen here
            // (and its job stopped below) or finds this record, never runs past it. The job's lock is
            // taken inside it (gate, then job: the declared order), so a replace or a purge, which
            // take the gate to drop the job, can't run between finding it and reading its status
            lock (_enqueueGate)
            {
                if (!TryResolve(jobExternalId, out unmatchedScanJob) || unmatchedScanJob == null)
                {
                    // Already ended some way (replaced, expired, failed): that stands, nothing is changed
                    if (_records.TryGet(jobExternalId, out var record) && record != null) return record.Status;
                    RecordBeforeStart(jobExternalId, status, errorReason, origin);
                    return status;
                }

                lock (unmatchedScanJob)
                {
                    // Only an active job is stopped, and once: so it is announced once, the only
                    // event of its stop
                    if (!UnmatchedScanStatus.IsActive(unmatchedScanJob.Status)) return unmatchedScanJob.Status;
                    // Only a participant fails an active scan: a mistake or a stranger changes nothing. A cancel is open
                    // to every browser (the Jobs page asks first). A joiner past the cap of joiners is no participant:
                    // its fail is refused too (not_a_participant), and the page treats that refusal as the start's end
                    if (status == UnmatchedScanStatus.Failed && !unmatchedScanJob.IsParticipantLocked(origin))
                        throw new UnmatchedScanNotParticipantException(jobExternalId);

                    // A tab that joined the scan gives up on its own start, not on the shared scan: only its id ends,
                    // recorded Failed and naming the scan, which keeps running for the origin and the other joiners.
                    // No event: nothing about the scan changed. A cancel under a joined id is the Jobs page's own and
                    // still stops the scan
                    if (status == UnmatchedScanStatus.Failed
                        && unmatchedScanJob.JobExternalId != jobExternalId)
                    {
                        EndJoinedId(unmatchedScanJob, jobExternalId, errorReason, origin);
                        return UnmatchedScanStatus.Failed;
                    }
                    // The hour of retention starts now, although a scan that can't be interrupted (a
                    // directory listing) may still run past it: the worker's late writes are dropped
                    // (UpdateJob ignores a job the queue no longer has, and one stopped here)
                    unmatchedScanJob.CompletedAt = UtcNow;
                    SignalJobEnded();
                    unmatchedScanJob.Status = status;
                    unmatchedScanJob.Error = error;
                    unmatchedScanJob.ErrorReason = errorReason;
                    // At the point of the change, under the gate and the job's lock, named by the command's ids
                    AnnounceEnded(unmatchedScanJob, origin);
                    callbacks = unmatchedScanJob.RequestCancellation();
                }
            }

            // Never awaited, so a slow callback holds nobody up; looked at only to log what one threw, which
            // must neither be lost nor undo a stop that happened
            var stoppedJobId = unmatchedScanJob.Id;
            _ = callbacks.ContinueWith(
                finished => _logger.LogError(
                    finished.Exception,
                    "A callback of the token of unmatched scan job {JobId} threw when it was stopped",
                    stoppedJobId),
                CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted,
                TaskScheduler.Default);
            _logger.LogInformation("Stopped unmatched scan job {JobId} as {Status}", unmatchedScanJob.Id, status);
            return status;
        }

        // Called under _enqueueGate and the job's lock. The joined id stops leading to the scan and gets its own record,
        // which names the scan and carries its actors
        private void EndJoinedId(UnmatchedScanJob unmatchedScanJob, Guid joinedId, string? errorReason, JobEventOrigin? origin)
        {
            unmatchedScanJob.FailJoinedId(joinedId);
            _jobIdByJobExternalId.TryRemove(KeyValuePair.Create(joinedId, unmatchedScanJob.Id));
            _records.AddJoined(
                joinedId,
                new UnmatchedScanJobRecord(
                    UnmatchedScanStatus.Failed,
                    null,
                    errorReason,
                    UtcNow,
                    unmatchedScanJob.ActorsLocked(),
                    ScanJobExternalId: unmatchedScanJob.JobExternalId));
            _logger.LogInformation(
                "The start {JobExternalId} that joined unmatched scan job {JobId} failed on its own: the scan goes on",
                joinedId,
                unmatchedScanJob.Id);
        }

        // Called under _enqueueGate. Nothing is announced: there is no job to tell the page about
        private void RecordBeforeStart(Guid jobExternalId, string status, string? errorReason, JobEventOrigin? origin)
        {
            // The records never keep the empty id (Add drops it): nothing is recorded, so nothing is logged
            if (jobExternalId == Guid.Empty) return;
            // Nobody started it yet: the command that ended it is the only one the record knows
            _records.Add(
                jobExternalId,
                new UnmatchedScanJobRecord(
                    status,
                    null,
                    errorReason,
                    UtcNow,
                    UnmatchedScanActors.None with { LastChangeBy = origin }),
                beforeStart: true);
            _logger.LogInformation("Recorded unmatched scan {JobExternalId} as {Status} before its job existed", jobExternalId, status);
        }
    }
}
