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

    public class UnmatchedScanJob
    {
        public Guid Id { get; set; } = Guid.NewGuid();
        public string RootFolderPath { get; set; } = string.Empty;
        public DateTime EnqueuedAt { get; set; } = DateTime.UtcNow;
        public DateTime? CompletedAt { get; set; }
        public string Status { get; set; } = "Queued";
        public string? Error { get; set; }
        // UnmatchedScanFailureReason of a failed job: what the page may say about the failure
        public string? ErrorReason { get; set; }
        public List<UnmatchedFileResult>? Results { get; set; }
        public List<string> Warnings { get; set; } = new();

        // How long an ended job stays: the page shows its results until then
        private const int RetentionHours = 1;
        public static readonly TimeSpan RetainedFor = TimeSpan.FromHours(RetentionHours);

        // When the server removes this job; none while it is queued or running, nor until it has its
        // end time (a job is finalised end time first, but a reader without its lock may see either)
        [JsonIgnore]
        public DateTime? ExpiresAt => Status is "Completed" or "Failed" or "Canceled" && CompletedAt is { } completedAt
            ? completedAt + RetainedFor
            : null;

        // The fallback UUIDs of the starts that led to this job (pages that lost the answer find it
        // by them); changed under the job's lock
        internal List<Guid> FallbackUUIDs { get; } = new();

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
                    Warnings);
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
        IReadOnlyList<string> Warnings);

    public interface IUnmatchedScanQueueService
    {
        // The job's id is always the server's. fallbackUUID: a UUID the page made and saved before
        // asking, to find the job when the answer (its id) never came. Known for the same folder:
        // that job, never a second run; known for another folder:
        // UnmatchedScanFallbackUUIDConflictException. A start joining a running scan of the folder
        // adds its UUID to that job.
        Task<Guid> EnqueueAsync(string rootFolderPath, Guid? fallbackUUID = null);
        bool TryGetJob(Guid id, out UnmatchedScanJob? job);
        // By the job's id, or one of its fallback UUIDs
        bool TryFindJob(Guid idOrFallbackUUID, out UnmatchedScanJob? job);
        void UpdateJob(
            Guid id,
            string status,
            List<UnmatchedFileResult>? results = null,
            string? error = null,
            List<string>? warnings = null,
            string? errorReason = null);
        bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? job);
        // Cancels a queued or running job (status Canceled), found by its id or one of its fallback
        // UUIDs; a finished one is left as it is
        bool TryCancel(Guid idOrFallbackUUID, out UnmatchedScanJob? job);
        ChannelReader<UnmatchedScanJob> Reader { get; }
    }

    // A fallback UUID already used for another root folder
    public sealed class UnmatchedScanFallbackUUIDConflictException(Guid fallbackUUID)
        : InvalidOperationException($"The fallback UUID {fallbackUUID} is already used for another folder.")
    {
        public Guid FallbackUUID { get; } = fallbackUUID;
    }

    public class UnmatchedScanQueueService : IUnmatchedScanQueueService
    {
        private readonly ConcurrentDictionary<Guid, UnmatchedScanJob> _jobs = new();
        private readonly object _enqueueGate = new();
        private readonly ConcurrentDictionary<Guid, Guid> _jobIdByFallbackUUID = new();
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
            foreach (var (id, job) in _jobs)
            {
                // Under the job's lock: never while UpdateJob or TryCancel is finalising it
                lock (job)
                {
                    if (job.ExpiresAt is not { } expiresAt || expiresAt > now) continue;
                }

                Forget(job);
                _lastJobByPath.TryRemove(KeyValuePair.Create(job.RootFolderPath, id));
            }
        }

        // Removes a job, and the fallback UUIDs that led to it
        private void Forget(UnmatchedScanJob job)
        {
            _jobs.TryRemove(KeyValuePair.Create(job.Id, job));
            Guid[] fallbackUUIDs;
            lock (job) fallbackUUIDs = job.FallbackUUIDs.ToArray();
            foreach (var fallbackUUID in fallbackUUIDs)
                _jobIdByFallbackUUID.TryRemove(KeyValuePair.Create(fallbackUUID, job.Id));
        }

        private void Remember(UnmatchedScanJob job, Guid? fallbackUUID)
        {
            if (fallbackUUID is not { } uuid) return;
            lock (job) job.FallbackUUIDs.Add(uuid);
            _jobIdByFallbackUUID[uuid] = job.Id;
        }

        private bool TryResolve(Guid idOrFallbackUUID, out UnmatchedScanJob? job)
        {
            if (_jobs.TryGetValue(idOrFallbackUUID, out job)) return true;
            job = null;
            return _jobIdByFallbackUUID.TryGetValue(idOrFallbackUUID, out var jobId)
                && _jobs.TryGetValue(jobId, out job);
        }

        public async Task<Guid> EnqueueAsync(string rootFolderPath, Guid? fallbackUUID = null)
        {
            if (fallbackUUID == Guid.Empty)
                throw new ArgumentException("A fallback UUID cannot be empty.", nameof(fallbackUUID));
            PurgeExpired();
            var rootSemantics = await ResolvePathSemanticsAsync(rootFolderPath);
            UnmatchedScanJob job;
            // One start at a time from the check to the new job: two starts of one folder at the
            // same moment (two tabs, a resend) under different ids would otherwise both run
            lock (_enqueueGate)
            {
                // The same start sent again (a retry after a reload): the job it already led to
                if (fallbackUUID is { } uuid
                    && _jobIdByFallbackUUID.TryGetValue(uuid, out var knownId)
                    && _jobs.TryGetValue(knownId, out var known))
                    return SameFolderJob(known, uuid, rootFolderPath, rootSemantics);

                // Dedupe: if a queued/processing job exists for the same path, return it
                var existing = _jobs.Values.FirstOrDefault(j =>
                    AreEquivalentPaths(j.RootFolderPath, rootFolderPath, rootSemantics) &&
                    (j.Status == "Queued" || j.Status == "Processing"));

                if (existing != null)
                {
                    // This start joins it: a page that lost the answer finds it by its UUID
                    Remember(existing, fallbackUUID);
                    _logger.LogInformation("Deduping unmatched scan job {JobId} for path {Path}", existing.Id, rootFolderPath);
                    return existing.Id;
                }

                job = new UnmatchedScanJob { RootFolderPath = rootFolderPath };
                Remember(job, fallbackUUID);
                _jobs[job.Id] = job;
            }
            _logger.LogInformation("Enqueueing unmatched scan job {JobId} for {Path}", job.Id, rootFolderPath);
            await _channel.Writer.WriteAsync(job);
            return job.Id;
        }

        private static Guid SameFolderJob(
            UnmatchedScanJob job,
            Guid fallbackUUID,
            string rootFolderPath,
            FileSystemPathSemantics? rootSemantics)
        {
            if (!AreEquivalentPaths(job.RootFolderPath, rootFolderPath, rootSemantics))
                throw new UnmatchedScanFallbackUUIDConflictException(fallbackUUID);
            return job.Id;
        }

        public bool TryGetJob(Guid id, out UnmatchedScanJob? job)
        {
            PurgeExpired();
            return _jobs.TryGetValue(id, out job);
        }

        public bool TryFindJob(Guid idOrFallbackUUID, out UnmatchedScanJob? job)
        {
            PurgeExpired();
            return TryResolve(idOrFallbackUUID, out job);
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
            UnmatchedScanJob? replaced = null;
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
                    var hadPrevious = _lastJobByPath.TryGetValue(job.RootFolderPath, out var previous);
                    _lastJobByPath[job.RootFolderPath] = id;
                    if (hadPrevious && previous != id) _jobs.TryGetValue(previous, out replaced);
                }
            }
            // Outside this job's lock: Forget takes the replaced job's
            if (replaced != null) Forget(replaced);
        }

        public bool TryCancel(Guid idOrFallbackUUID, out UnmatchedScanJob? job)
        {
            if (!TryResolve(idOrFallbackUUID, out job) || job == null) return false;
            lock (job)
            {
                if (job.Status is not ("Queued" or "Processing")) return true;
                job.CompletedAt = DateTime.UtcNow;
                job.Status = "Canceled";
                job.RequestCancellation();
            }
            _logger.LogInformation("Canceled unmatched scan job {JobId}", job.Id);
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
