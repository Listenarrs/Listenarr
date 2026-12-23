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
using Listenarr.Domain.Common;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Audiobooks.Jobs
{
    // A start whose id is the one of a scan the server holds: its own, or one a joining start left
    public partial class UnmatchedScanQueueService
    {
        // Called under _enqueueGate. What the server answers, by what became of the scan and by the send:
        // - another folder's scan: never taken over, whatever the send
        // - an active scan: its state, no action and no event, whatever the send
        // - a scan that ended and is still held: the first send reuses an id, a resend asks what became of its
        //   start and is told how the scan ended, never answered as a start (that would only hold until the drop)
        private UnmatchedScanStartResult AnswerKnownJob(
            UnmatchedScanJob unmatchedScanJob,
            Guid jobExternalId,
            string rootFolderPath,
            FileSystemPathSemantics? rootSemantics,
            bool resend)
        {
            if (!AreEquivalentPaths(unmatchedScanJob.RootFolderPath, rootFolderPath, rootSemantics))
                throw new UnmatchedScanJobExternalIdConflictException(jobExternalId);
            var known = unmatchedScanJob.Snapshot();
            var isJoinedId = unmatchedScanJob.JobExternalId != jobExternalId;
            if (!UnmatchedScanStatus.IsActive(known.Status))
            {
                if (!resend) throw new UnmatchedScanJobIdReusedException(jobExternalId);
                throw new UnmatchedScanJobEndedException(
                    jobExternalId,
                    new UnmatchedScanJobRecord(
                        known.Status,
                        null,
                        known.ErrorReason,
                        UtcNow,
                        known.Actors,
                        known.LatestEventId,
                        null,
                        isJoinedId ? unmatchedScanJob.JobExternalId : null));
            }

            // A joining start's scan is the one it joined: it is answered as joined, naming the scan
            if (isJoinedId)
                return new UnmatchedScanStartResult(
                    unmatchedScanJob.JobExternalId,
                    UnmatchedScanStartOutcome.Joined,
                    new UnmatchedScanBlocker(unmatchedScanJob.RootFolderPath, unmatchedScanJob.EnqueuedAt),
                    known.Actors,
                    known.LatestEventId);
            // Its own job: started unless it still waits behind another one
            var blockedBy = known.Status == UnmatchedScanStatus.Queued ? FindBlockerAhead(unmatchedScanJob) : null;
            return new UnmatchedScanStartResult(
                unmatchedScanJob.JobExternalId,
                blockedBy == null ? UnmatchedScanStartOutcome.Started : UnmatchedScanStartOutcome.Queued,
                blockedBy,
                known.Actors,
                known.LatestEventId);
        }

        // Called under _enqueueGate and the job's lock. Past the cap, or for an id that already failed on this scan, the
        // join is still answered but its id is not kept: a resend of it after the scan ended would then start a new
        // scan, as before ids were kept
        private void KeepJoinedId(UnmatchedScanJob unmatchedScanJob, Guid joinedId)
        {
            if (unmatchedScanJob.TryAddJoinedId(joinedId))
                _jobIdByJobExternalId[joinedId] = unmatchedScanJob.Id;
            else
                _logger.LogWarning(
                    "Job {JobId} does not keep the joined id {JobExternalId} (it holds {Max} at most, or the id failed on it): the start joins it without being kept",
                    unmatchedScanJob.Id,
                    joinedId,
                    UnmatchedScanJob.MaxJoinedIds);
        }
    }
}
