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
using System.Collections.Concurrent;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using Listenarr.Domain.Common;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Audiobooks.Jobs
{
    public class UnmatchedFileResult
    {
        public string FullPath { get; set; } = string.Empty;
        public List<string> SourceFiles { get; set; } = new();
        public string RelativePath { get; set; } = string.Empty;
        public string BookFolder { get; set; } = string.Empty;
        public long Size { get; set; }
        public int FileCount { get; set; }
        // Sum of every scanned audio file, or null when any duration is unavailable.
        public double? DurationSeconds { get; set; }
        public string? Title { get; set; }
        public string? Author { get; set; }
        public string? Series { get; set; }
        public string? SeriesNumber { get; set; }
        public string? Year { get; set; }
        public string? Narrator { get; set; }
        public List<string> Narrators { get; set; } = new();
        public string? Description { get; set; }
        public string? CoverPath { get; set; }
        public string? Asin { get; set; }
        public string Format { get; set; } = string.Empty;
    }

    public static class UnmatchedScanPublicError
    {
        public static string? FromInternal(string? error) =>
            string.IsNullOrWhiteSpace(error)
                ? null
                : "The unmatched scan failed. Review the server logs for details.";
    }

    // A job changes only under its lock, and only in the queue (UpdateJob, TryCancel, a start joining
    // it): the setters are internal so nothing else can write one, half done or not. Read it whole
    // with Snapshot(), never field by field.
    public class UnmatchedScanJob
    {
        public Guid Id { get; init; } = Guid.NewGuid();
        public string RootFolderPath { get; init; } = string.Empty;
        public DateTime EnqueuedAt { get; internal set; } = DateTime.UtcNow;
        public DateTime? CompletedAt { get; internal set; }
        public string Status { get; internal set; } = "Queued";
        public string? Error { get; internal set; }
        // UnmatchedScanFailureReason of a failed job: what the page may say about the failure
        public string? ErrorReason { get; internal set; }
        public List<UnmatchedFileResult>? Results { get; internal set; }
        public List<string> Warnings { get; internal set; } = new();

        // How long an ended job stays: the page shows its results until then
        private const int RetentionHours = 1;
        public static readonly TimeSpan RetainedFor = TimeSpan.FromHours(RetentionHours);

        // When the server removes this job; none while it is queued or running, nor until it has its
        // end time. Read under the job's lock (Snapshot, the purge): it reads two fields
        [JsonIgnore]
        internal DateTime? ExpiresAt => Status is "Completed" or "Failed" or "Canceled" && CompletedAt is { } completedAt
            ? completedAt + RetainedFor
            : null;

        // EXTERNAL: made by the client (the browser), not by the server. Never take one for Id, nor
        // trust it as a server identity: any client can send any UUID. Only the answers and events
        // sent to clients name the job by them (jobExternalId / jobExternalIds, the same names in the
        // JSON and the front end); the server keys its jobs by Id. The UUIDs of the starts that led
        // to this job (a start joining a running scan adds its own); changed under the job's lock,
        // read with Snapshot()
        [JsonIgnore]
        internal List<Guid> JobExternalIds { get; } = new();

        // Canceled by the user: a queued job is skipped, a running one stops at its next checkpoint
        private readonly CancellationTokenSource _cancellation = new();

        [JsonIgnore]
        public CancellationToken CancellationToken => _cancellation.Token;

        internal void RequestCancellation() => _cancellation.Cancel();

        // One consistent copy: the queue updates a job under its lock, field by field, so a reader
        // without it could see Completed before the results, or Failed before its reason
        public UnmatchedScanJobSnapshot Snapshot()
        {
            lock (this)
            {
                return new UnmatchedScanJobSnapshot(
                    Id,
                    Status,
                    Error,
                    ErrorReason,
                    EnqueuedAt,
                    CompletedAt,
                    ExpiresAt,
                    Results,
                    Warnings,
                    JobExternalIds.ToArray());
            }
        }
    }

    // A job as it was at one moment (see UnmatchedScanJob.Snapshot)
    public sealed record UnmatchedScanJobSnapshot(
        Guid Id,
        string Status,
        string? Error,
        string? ErrorReason,
        DateTime EnqueuedAt,
        DateTime? CompletedAt,
        DateTime? ExpiresAt,
        IReadOnlyList<UnmatchedFileResult>? Results,
        IReadOnlyList<string> Warnings,
        IReadOnlyList<Guid> JobExternalIds);

    public interface IUnmatchedScanQueueService
    {
        // jobExternalId: EXTERNAL, made by the client, not by the server (see
        // UnmatchedScanJob.JobExternalIds): the UUID the page made for the job and knows it by (the
        // job's Id stays on the server), the start's idempotency key. Known for the same folder: that job, never a second run; known
        // for another folder: UnmatchedScanJobExternalIdConflictException. A start joining a running scan
        // of the folder adds its UUID to that job.
        Task<Guid> EnqueueAsync(string rootFolderPath, Guid jobExternalId);
        bool TryGetJob(Guid id, out UnmatchedScanJob? job);
        // By one of the job's external ids only: what a client sends never finds a job by its Id
        bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob);
        void UpdateJob(
            Guid id,
            string status,
            List<UnmatchedFileResult>? results = null,
            string? error = null,
            List<string>? warnings = null,
            string? errorReason = null);
        bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? job);
        // Cancels a queued or running job (status Canceled), found by one of its external ids only;
        // a finished one is left as it is
        bool TryCancel(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob);
        ChannelReader<UnmatchedScanJob> Reader { get; }
    }

    // A job external id already used for another root folder
    public sealed class UnmatchedScanJobExternalIdConflictException(Guid jobExternalId)
        : InvalidOperationException($"The job external id {jobExternalId} is already used for another folder.")
    {
        public Guid JobExternalId { get; } = jobExternalId;
    }

    // A start that would join a running scan already joined by MaxJobExternalIds starts: refused, so
    // a client sending starts in a loop can't grow the job (its ids, its end event) without bound
    public sealed class UnmatchedScanTooManyStartsException()
        : InvalidOperationException("Too many starts joined this scan.");

    public class UnmatchedScanQueueService : IUnmatchedScanQueueService
    {
        // Starts a job takes (its own, and those joining it while it runs); see UnmatchedScanTooManyStartsException
        internal const int MaxJobExternalIds = 10;

        private readonly ConcurrentDictionary<Guid, UnmatchedScanJob> _jobs = new();
        private readonly object _enqueueGate = new();
        private readonly ConcurrentDictionary<Guid, Guid> _jobIdByJobExternalId = new();
        private readonly ConcurrentDictionary<string, Guid> _lastJobByPath = new(StringComparer.Ordinal);
        private readonly Channel<UnmatchedScanJob> _channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        private readonly ILogger<UnmatchedScanQueueService> _logger;
        private readonly IFileSystemSemanticsResolver _semanticsResolver;

        public UnmatchedScanQueueService(
            ILogger<UnmatchedScanQueueService> logger,
            IFileSystemSemanticsResolver semanticsResolver)
        {
            _logger = logger;
            _semanticsResolver = semanticsResolver;
        }

        public ChannelReader<UnmatchedScanJob> Reader => _channel.Reader;

        // Run on every access, not only when a scan starts: otherwise the last scans' results would
        // stay in memory for good once nobody scans again
        private void PurgeExpired()
        {
            var now = DateTime.UtcNow;
            foreach (var (unmatchedScanJobId, unmatchedScanJob) in _jobs)
            {
                // Under the job's lock: never while UpdateJob or TryCancel is finalising it
                lock (unmatchedScanJob)
                {
                    if (unmatchedScanJob.ExpiresAt is not { } expiresAt || expiresAt > now) continue;
                }

                Forget(unmatchedScanJob);
                _lastJobByPath.TryRemove(KeyValuePair.Create(unmatchedScanJob.RootFolderPath, unmatchedScanJobId));
            }
        }

        // Removes a job, and the job external ids that led to it
        private void Forget(UnmatchedScanJob unmatchedScanJob)
        {
            _jobs.TryRemove(KeyValuePair.Create(unmatchedScanJob.Id, unmatchedScanJob));
            Guid[] jobExternalIds;
            lock (unmatchedScanJob) jobExternalIds = unmatchedScanJob.JobExternalIds.ToArray();
            foreach (var jobExternalId in jobExternalIds)
                _jobIdByJobExternalId.TryRemove(KeyValuePair.Create(jobExternalId, unmatchedScanJob.Id));
        }

        private void Remember(UnmatchedScanJob unmatchedScanJob, Guid jobExternalId)
        {
            lock (unmatchedScanJob) unmatchedScanJob.JobExternalIds.Add(jobExternalId);
            _jobIdByJobExternalId[jobExternalId] = unmatchedScanJob.Id;
        }

        private bool TryResolve(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob)
        {
            unmatchedScanJob = null;
            return _jobIdByJobExternalId.TryGetValue(jobExternalId, out var unmatchedScanJobId)
                && _jobs.TryGetValue(unmatchedScanJobId, out unmatchedScanJob);
        }

        public async Task<Guid> EnqueueAsync(string rootFolderPath, Guid jobExternalId)
        {
            if (jobExternalId == Guid.Empty)
                throw new ArgumentException("A job external id cannot be empty.", nameof(jobExternalId));
            PurgeExpired();
            var rootSemantics = await ResolvePathSemanticsAsync(rootFolderPath);
            UnmatchedScanJob newUnmatchedScanJob;
            // One start at a time from the check to the new job: two starts of one folder at the
            // same moment (two tabs, a resend) under different ids would otherwise both run
            lock (_enqueueGate)
            {
                // The same start sent again (a retry after a reload): the job it already led to
                if (_jobIdByJobExternalId.TryGetValue(jobExternalId, out var knownUnmatchedScanJobId)
                    && _jobs.TryGetValue(knownUnmatchedScanJobId, out var knownUnmatchedScanJob))
                    return SameFolderJob(knownUnmatchedScanJob, jobExternalId, rootFolderPath, rootSemantics);

                // Dedupe: a queued or running job of the same folder is joined, checked and joined
                // under its lock, so never on a status a cancel or its end is changing
                foreach (var candidateJob in _jobs.Values)
                {
                    if (!AreEquivalentPaths(candidateJob.RootFolderPath, rootFolderPath, rootSemantics)) continue;
                    lock (candidateJob)
                    {
                        if (candidateJob.Status is not ("Queued" or "Processing")) continue;
                        if (candidateJob.JobExternalIds.Count >= MaxJobExternalIds)
                            throw new UnmatchedScanTooManyStartsException();
                        // This start joins it: its page knows it by its own external id
                        Remember(candidateJob, jobExternalId);
                    }
                    _logger.LogInformation("Deduping unmatched scan job {JobId} for path {Path}", candidateJob.Id, rootFolderPath);
                    return candidateJob.Id;
                }

                newUnmatchedScanJob = new UnmatchedScanJob { RootFolderPath = rootFolderPath };
                Remember(newUnmatchedScanJob, jobExternalId);
                _jobs[newUnmatchedScanJob.Id] = newUnmatchedScanJob;
            }
            _logger.LogInformation("Enqueueing unmatched scan job {JobId} for {Path}", newUnmatchedScanJob.Id, rootFolderPath);
            await _channel.Writer.WriteAsync(newUnmatchedScanJob);
            return newUnmatchedScanJob.Id;
        }

        private static Guid SameFolderJob(
            UnmatchedScanJob unmatchedScanJob,
            Guid jobExternalId,
            string rootFolderPath,
            FileSystemPathSemantics? rootSemantics)
        {
            if (!AreEquivalentPaths(unmatchedScanJob.RootFolderPath, rootFolderPath, rootSemantics))
                throw new UnmatchedScanJobExternalIdConflictException(jobExternalId);
            return unmatchedScanJob.Id;
        }

        public bool TryGetJob(Guid id, out UnmatchedScanJob? job)
        {
            PurgeExpired();
            return _jobs.TryGetValue(id, out job);
        }

        public bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob)
        {
            PurgeExpired();
            return TryResolve(jobExternalId, out unmatchedScanJob);
        }

        public void UpdateJob(
            Guid id,
            string status,
            List<UnmatchedFileResult>? results = null,
            string? error = null,
            List<string>? warnings = null,
            string? errorReason = null)
        {
            if (!_jobs.TryGetValue(id, out var job)) return;
            UnmatchedScanJob? replacedUnmatchedScanJob = null;
            lock (job)
            {
                // A canceled job stays canceled: its late progress, results or failure are dropped
                if (job.Status == "Canceled") return;
                // The end time first, then the status: an ended job only expires once it has one
                if (status is "Completed" or "Failed") job.CompletedAt = DateTime.UtcNow;
                job.Status = status;
                job.Error = error;
                job.ErrorReason = errorReason;
                if (results != null) job.Results = results;
                if (warnings != null) job.Warnings = warnings;
                if (status == "Completed")
                {
                    // The folder's results are now this scan's: the page can no longer show the
                    // previous ones, so their job is dropped (asking about it gives a 404)
                    var hadPreviousUnmatchedScanJob = _lastJobByPath.TryGetValue(job.RootFolderPath, out var previousUnmatchedScanJobId);
                    _lastJobByPath[job.RootFolderPath] = id;
                    if (hadPreviousUnmatchedScanJob && previousUnmatchedScanJobId != id) _jobs.TryGetValue(previousUnmatchedScanJobId, out replacedUnmatchedScanJob);
                }
            }
            // Outside this job's lock: Forget takes the replaced job's
            if (replacedUnmatchedScanJob != null) Forget(replacedUnmatchedScanJob);
        }

        public bool TryCancel(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob)
        {
            if (!TryResolve(jobExternalId, out unmatchedScanJob) || unmatchedScanJob == null) return false;
            lock (unmatchedScanJob)
            {
                if (unmatchedScanJob.Status is not ("Queued" or "Processing")) return true;
                unmatchedScanJob.CompletedAt = DateTime.UtcNow;
                unmatchedScanJob.Status = "Canceled";
                unmatchedScanJob.RequestCancellation();
            }
            _logger.LogInformation("Canceled unmatched scan job {JobId}", unmatchedScanJob.Id);
            return true;
        }

        public bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? job)
        {
            job = null;
            PurgeExpired();
            if (!_lastJobByPath.TryGetValue(rootFolderPath, out var jobId)) return false;
            return _jobs.TryGetValue(jobId, out job);
        }

        private async Task<FileSystemPathSemantics?> ResolvePathSemanticsAsync(string path)
        {
            try
            {
                if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                        path,
                        out var canonicalPath,
                        out _))
                {
                    return null;
                }

                var resolution = await _semanticsResolver.ResolveAsync(
                    canonicalPath,
                    FileSystemCaseSensitivityMode.Auto);
                return resolution.State == PathIdentityState.Valid ? resolution.Semantics : null;
            }
            catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException))
            {
                _logger.LogDebug(exception, "Failed to resolve unmatched scan path semantics for {Path}", LogRedaction.SanitizeFilePath(path));
                return null;
            }
        }

        private static bool AreEquivalentPaths(
            string left,
            string right,
            FileSystemPathSemantics? semantics)
        {
            return semantics != null
                ? FileSystemPathIdentity.AreEquivalent(left, right, semantics.Value)
                : string.Equals(left, right, StringComparison.Ordinal);
        }
    }
}
