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
        public JobHandlerResult List()
        {
            // The type's latest event id is read BEFORE the jobs. A job's state is written before its event is queued,
            // so the jobs read after the id include every change up to it; a change landing between the two reads comes
            // as an event after the id, and applying it twice is harmless. Read the other way round, the id could
            // cover an event whose change the list missed, and a tab (which drops every event up to the list's id)
            // would show the old state for good
            var latestEventId = jobEvents.LatestEventId(JobType)?.ToString();
            return JobHandlerResult.Ok(new UnmatchedScanListResponse(
                queue.ListJobs().Select(listing => new UnmatchedScanListedJobResponse(listing)).ToList(),
                latestEventId,
                jobEvents.BootTimestamp,
                jobEvents.EventReplayLimit));
        }

        // What the server holds or remembers of a scan (a record for 24 hours once it was dropped; not found only for
        // an id it has no trace of: after a restart, or before its start arrived)
        public JobHandlerResult Status(Guid jobExternalId)
        {
            var found = queue.Find(jobExternalId);
            if (found.Job != null) return JobHandlerResult.Ok(StatusOfJob(found.Job, jobExternalId));
            if (found.Record != null) return JobHandlerResult.Ok(StatusOfRecord(jobExternalId, found));
            return JobNotFound();
        }

        // The results of a scan: its own while the server holds it, none (with what became of it) after
        public JobHandlerResult Results(Guid jobExternalId)
        {
            var found = queue.Find(jobExternalId);
            if (found.Job is not { } unmatchedScanJob)
            {
                if (found.Record is not { } record) return JobNotFound();
                return JobHandlerResult.Ok(new UnmatchedScanResultsResponse(
                    jobExternalId,
                    record.Actors ?? UnmatchedScanActors.None,
                    LatestEventOf(found),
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
        private static JobEventId? LatestEventOf(UnmatchedScanFound found) =>
            found.ScanLatestEventId ?? found.Record!.LatestEventId;

        private static UnmatchedScanStatusResponse StatusOfRecord(Guid jobExternalId, UnmatchedScanFound found) =>
            StatusOfRecord(jobExternalId, found.Record!, LatestEventOf(found));

        private static UnmatchedScanStatusResponse StatusOfRecord(Guid jobExternalId, UnmatchedScanJobRecord record, JobEventId? latestEventId) =>
            new(jobExternalId, record.Actors ?? UnmatchedScanActors.None, latestEventId, record.Status)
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

        // Who acted on a scan, its latest sent event and its status, as a status query reads them (through Find, so the
        // record of a joined id answers the scan's latest event too): from the scan the server holds, else from its record
        private (UnmatchedScanActors Actors, JobEventId? LatestEventId, string Status) KnownAbout(Guid jobExternalId)
        {
            var found = queue.Find(jobExternalId);
            if (found.Job != null)
            {
                var snapshot = found.Job.Snapshot();
                return (snapshot.Actors, snapshot.LatestEventId, snapshot.Status);
            }

            return found.Record is { } record
                ? (record.Actors ?? UnmatchedScanActors.None, LatestEventOf(found), record.Status)
                : (UnmatchedScanActors.None, null, UnmatchedScanStatus.Canceled);
        }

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
