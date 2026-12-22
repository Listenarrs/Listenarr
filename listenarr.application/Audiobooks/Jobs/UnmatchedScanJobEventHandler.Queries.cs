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
using Listenarr.Domain.Common;

namespace Listenarr.Application.Audiobooks.Jobs
{
    // The queries of the handler, and what every answer about a scan takes from the queue
    public sealed partial class UnmatchedScanJobEventHandler
    {
        // Every scan the server holds, newest first, without its results, with the type's last event
        public JobHandlerResult List() =>
            JobHandlerResult.Ok(new UnmatchedScanListResponse(
                queue.ListJobs().Select(listing => new UnmatchedScanListedJobResponse(listing)).ToList(),
                jobEvents.LatestEventId(JobType)?.ToString(),
                jobEvents.BootTimestamp,
                jobEvents.EventReplayLimit));

        // What the server holds or remembers of a scan (a record for 24 hours once it was dropped; not found only for
        // an id it has no trace of: after a restart, or before its start arrived)
        public JobHandlerResult Status(Guid jobExternalId)
        {
            if (queue.TryFindJob(jobExternalId, out var unmatchedScanJob) && unmatchedScanJob != null)
                return JobHandlerResult.Ok(StatusOfJob(unmatchedScanJob, jobExternalId));
            if (queue.TryFindRecord(jobExternalId, out var record) && record != null)
                return JobHandlerResult.Ok(StatusOfRecord(jobExternalId, record));
            return JobNotFound();
        }

        // The results of a scan: its own while the server holds it, none (with what became of it) after
        public JobHandlerResult Results(Guid jobExternalId)
        {
            if (!queue.TryFindJob(jobExternalId, out var unmatchedScanJob) || unmatchedScanJob == null)
            {
                if (!queue.TryFindRecord(jobExternalId, out var record) || record == null) return JobNotFound();
                return JobHandlerResult.Ok(new UnmatchedScanResultsResponse(
                    jobExternalId,
                    record.Actors ?? UnmatchedScanActors.None,
                    LatestEventOf(record),
                    record.Status,
                    [])
                {
                    ScanJobExternalId = record.ScanJobExternalId,
                    ReplacedBy = record.ReplacedBy,
                    ErrorReason = record.ErrorReason,
                });
            }

            var snapshot = unmatchedScanJob.Snapshot();
            return JobHandlerResult.Ok(new UnmatchedScanResultsResponse(
                jobExternalId,
                snapshot.Actors,
                snapshot.LatestEventId,
                snapshot.Status,
                snapshot.Results ?? [])
            {
                ScanJobExternalId = ScanAskedUnder(jobExternalId, snapshot),
                Error = UnmatchedScanPublicError.FromInternal(snapshot.Error, snapshot.ErrorReason),
                ErrorReason = FailureReasonOf(snapshot),
                EnqueuedAt = snapshot.EnqueuedAt,
                CompletedAt = snapshot.CompletedAt,
                ExpiresAt = snapshot.ExpiresAt,
                Warnings = snapshot.Warnings,
            });
        }

        // A folder's saved results (the last completed scan's, minus what the library took since) and its latest scan
        public async Task<JobHandlerResult> FolderResultsAsync(int rootFolderId)
        {
            var folder = await rootFolders.GetByIdAsync(rootFolderId);
            if (folder == null)
                return JobHandlerResult.Error(NotFoundStatus, UnmatchedScanErrorCodes.RootFolderNotFound, "Root folder not found");
            if (!queue.TryGetLastJobForPath(folder.Path, out var lastUnmatchedScanJob) || lastUnmatchedScanJob == null)
                return JobHandlerResult.Ok(new UnmatchedScanFolderResultsResponse(rootFolderId, null, [], [], null));

            var snapshot = lastUnmatchedScanJob.Snapshot();
            // Filter out items already added to the library since the scan ran
            var trackedPathSemantics = await ResolveFolderSemanticsAsync(folder);
            var trackedFromFiles = await fileRepository.GetAllFilePathsAsync(trackedPathSemantics);
            var trackedFromAudiobooks = (await audiobookRepository.GetAllAsync())
                .Where(audiobook => audiobook.FilePath != null)
                .Select(audiobook => audiobook.FilePath!)
                .ToList();
            var tracked = trackedFromFiles
                .Concat(trackedFromAudiobooks)
                .Select(path => TryCanonicalizePathForComparison(path, trackedPathSemantics))
                .Where(path => path != null)
                .Select(path => path!)
                .ToHashSet(trackedPathSemantics.Comparer);
            var untracked = (snapshot.Results ?? [])
                .Where(result =>
                {
                    var canonicalPath = TryCanonicalizePathForComparison(result.FullPath, trackedPathSemantics);
                    return canonicalPath != null
                        && !tracked.Contains(canonicalPath)
                        && fileSystem.FileExists(result.FullPath);
                })
                .ToList();
            return JobHandlerResult.Ok(new UnmatchedScanFolderResultsResponse(
                rootFolderId,
                snapshot.CompletedAt,
                snapshot.Warnings,
                untracked,
                StatusOfJob(lastUnmatchedScanJob)));
        }

        // askedId is the id the page asked about: a joined id stands for the scan, and is answered as itself
        private UnmatchedScanStatusResponse StatusOfJob(UnmatchedScanJob unmatchedScanJob, Guid? askedId = null)
        {
            var snapshot = unmatchedScanJob.Snapshot();
            var answeredId = askedId ?? snapshot.JobExternalId;
            return new UnmatchedScanStatusResponse(answeredId, snapshot.Actors, snapshot.LatestEventId, snapshot.Status)
            {
                ScanJobExternalId = ScanAskedUnder(answeredId, snapshot),
                ExpiresAt = snapshot.ExpiresAt,
                // Only while it waits behind another active job
                BlockedBy = UnmatchedScanBlockerResponse.From(queue.FindBlocker(unmatchedScanJob, snapshot.Status)),
                ErrorReason = FailureReasonOf(snapshot),
            };
        }

        // The scan a joined id led to, named only when the id asked is not the scan's own
        private static Guid? ScanAskedUnder(Guid askedId, UnmatchedScanJobSnapshot snapshot) =>
            askedId == snapshot.JobExternalId ? null : snapshot.JobExternalId;

        // The record of a joined id follows the scan while the scan is still held (its drop moves the record itself)
        private JobEventId? LatestEventOf(UnmatchedScanJobRecord record) =>
            record.ScanJobExternalId is { } scanId && queue.TryFindJob(scanId, out var scan) && scan != null
                ? scan.Snapshot().LatestEventId ?? record.LatestEventId
                : record.LatestEventId;

        private UnmatchedScanStatusResponse StatusOfRecord(Guid jobExternalId, UnmatchedScanJobRecord record) =>
            new(jobExternalId, record.Actors ?? UnmatchedScanActors.None, LatestEventOf(record), record.Status)
            {
                ScanJobExternalId = record.ScanJobExternalId,
                ReplacedBy = record.ReplacedBy,
                ErrorReason = record.ErrorReason,
                Ended = record.End,
            };

        // A failure always has a reason the page can explain
        private static string? FailureReasonOf(UnmatchedScanJobSnapshot snapshot) =>
            snapshot.Status == UnmatchedScanStatus.Failed
                ? snapshot.ErrorReason ?? UnmatchedScanFailureReason.ScanFailed
                : null;

        // Who acted on a scan and its latest sent event: from the scan the server holds, else from its record
        private (UnmatchedScanActors Actors, JobEventId? LatestEventId) ActorsOf(Guid jobExternalId)
        {
            if (queue.TryFindJob(jobExternalId, out var unmatchedScanJob) && unmatchedScanJob != null)
            {
                var snapshot = unmatchedScanJob.Snapshot();
                return (snapshot.Actors, snapshot.LatestEventId);
            }

            return queue.TryFindRecord(jobExternalId, out var record) && record != null
                ? (record.Actors ?? UnmatchedScanActors.None, record.LatestEventId)
                : (UnmatchedScanActors.None, null);
        }

        private string StatusOf(Guid jobExternalId) =>
            queue.TryFindJob(jobExternalId, out var unmatchedScanJob) && unmatchedScanJob != null
                ? unmatchedScanJob.Snapshot().Status
                : queue.TryFindRecord(jobExternalId, out var record) && record != null
                    ? record.Status
                    : UnmatchedScanStatus.Canceled;

        private async Task<FileSystemPathSemantics> ResolveFolderSemanticsAsync(RootFolder folder)
        {
            if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    folder.Path,
                    out var canonicalPath,
                    out var reason))
            {
                throw new InvalidOperationException(reason);
            }

            var resolution = await semanticsResolver.ResolveAsync(canonicalPath, folder.CaseSensitivityMode);
            if (resolution.State != PathIdentityState.Valid)
            {
                throw new InvalidOperationException(
                    resolution.Reason ?? "Root folder filesystem identity could not be resolved.");
            }

            return resolution.Semantics;
        }

        private static string? TryCanonicalizePathForComparison(string? path, FileSystemPathSemantics semantics)
        {
            if (string.IsNullOrWhiteSpace(path)) return null;
            try
            {
                return FileSystemPathIdentity.Canonicalize(path, semantics.Syntax);
            }
            catch (ArgumentException)
            {
                return null;
            }
        }
    }
}
