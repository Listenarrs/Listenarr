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

    // The statuses of an unmatched scan job, as the answers and the page name them
    public static class UnmatchedScanStatus
    {
        public const string Queued = "Queued";
        public const string Processing = "Processing";
        public const string Completed = "Completed";
        public const string Failed = "Failed";
        public const string Canceled = "Canceled";

        // Queued or running: it can still be canceled, and a new start of its folder joins it
        public static bool IsActive(string status) => status is Queued or Processing;
    }

    // A job changes only under its lock, and only in the queue (UpdateJob, Cancel, ForceFailed): the setters
    // are internal so nothing else can write one, half done or not. Read it whole
    // with Snapshot(), never field by field.
    public class UnmatchedScanJob
    {
        public Guid Id { get; init; } = Guid.NewGuid();
        public string RootFolderPath { get; init; } = string.Empty;
        public DateTime EnqueuedAt { get; internal set; } = DateTime.UtcNow;
        public DateTime? CompletedAt { get; internal set; }
        public string Status { get; internal set; } = UnmatchedScanStatus.Queued;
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
        internal DateTime? ExpiresAt => (Status is UnmatchedScanStatus.Completed or UnmatchedScanStatus.Failed or UnmatchedScanStatus.Canceled)
            && CompletedAt is { } completedAt
            ? completedAt + RetainedFor
            : null;

        // EXTERNAL: made by the client (the browser), not by the server. Never take it for Id, nor
        // trust it as a server identity: any client can send any UUID. Only the answers and events
        // sent to clients name the job by it (jobExternalId, the same name in the JSON and the front
        // end); the server keys its jobs by Id. The id of the start that created the job: a job has
        // one. A start of its folder while it runs joins it and is answered with this id; the joining
        // start's own id is recorded nowhere
        public Guid JobExternalId { get; init; }

        // Canceled by the user: a queued job is skipped, a running one stops at its next checkpoint
        private readonly CancellationTokenSource _cancellation = new();

        public CancellationToken CancellationToken => _cancellation.Token;

        internal void RequestCancellation() => _cancellation.Cancel();

        // Status, error, times and the list references are read together under the lock: the queue
        // updates a job field by field, so a reader without it could see Completed before the
        // results, or Failed before its reason. The Results and Warnings lists themselves are
        // shared, not copied: the queue assigns each once and never changes it afterwards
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
                    JobExternalId);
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
        Guid JobExternalId);

    public interface IUnmatchedScanQueueService
    {
        // jobExternalId: EXTERNAL, made by the client, not by the server (see
        // UnmatchedScanJob.JobExternalId): the UUID the page made for the job and knows it by (the
        // job's Id stays on the server), the start's idempotency key. Known for the same folder: that
        // job, never a second run; known for another folder:
        // UnmatchedScanJobExternalIdConflictException. A new id while the folder is queued or scanned
        // joins that scan. Returns the external id of the job the start runs as: its own, or the one
        // of the scan it joined (which the page then follows); never the job's Id. A joining start's
        // id is recorded nowhere: sent again once the joined scan ended, it starts a new scan of the
        // folder (at worst a second scan; the first one's results go stale where they were shown).
        Task<Guid> EnqueueAsync(string rootFolderPath, Guid jobExternalId);
        // By the job's external id only: what a client sends never finds a job by its Id
        bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob);
        void UpdateJob(
            Guid id,
            string status,
            List<UnmatchedFileResult>? results = null,
            string? error = null,
            List<string>? warnings = null,
            string? errorReason = null);
        bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? job);
        // The worker's last resort when the Failed write of a job did not go through: the job must
        // not stay active (every later start of its folder would join it, and it would never expire)
        void ForceFailed(Guid unmatchedScanJobId, string error, string errorReason);
        // A cancel is final whenever it arrives, and answers the status it leaves. A queued or running
        // job (found by its external id only) becomes Canceled; a finished one is left as it is and
        // its real status is answered. An id no job has (the cancel got there before the start, or
        // the job expired) is remembered for an hour, at most 1000 ids (the oldest dropped first):
        // a start with it is refused with UnmatchedScanJobCanceledException, never run or joined,
        // and the cancel answers Canceled. One job serves every page following it: the one that
        // started it and those that joined it
        string Cancel(Guid jobExternalId);
        ChannelReader<UnmatchedScanJob> Reader { get; }
        // Each job Cancel cancels, once, as it is canceled: the worker reaches a queued job only
        // after the jobs before it, and a running one only stops at its next checkpoint, so it
        // announces the cancel from here at once (a tab following the job would wait)
        ChannelReader<UnmatchedScanJob> Canceled { get; }
    }

    public class UnmatchedScanQueueService : IUnmatchedScanQueueService
    {
        // The cancels remembered for ids with no job: more than a page can make in an hour, so the
        // cap only stops a client from growing the server's memory by sending cancels
        internal const int MaxCancelsBeforeStart = 1000;

        private readonly ConcurrentDictionary<Guid, UnmatchedScanJob> _jobs = new();
        // Lock order: _enqueueGate, then a job's lock. Nothing takes them the other way round
        private readonly object _enqueueGate = new();
        private readonly ConcurrentDictionary<Guid, Guid> _jobIdByJobExternalId = new();
        private readonly ConcurrentDictionary<string, Guid> _lastJobByPath = new(StringComparer.Ordinal);
        private readonly Channel<UnmatchedScanJob> _channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        private readonly Channel<UnmatchedScanJob> _canceled = Channel.CreateUnbounded<UnmatchedScanJob>();
        // External ids canceled before their job existed, and when. Guarded by _enqueueGate: the
        // cancel's look-up and its record, and a start's check, are each one step with the creation.
        // The queue is in the order the cancels came, so the oldest is at the front: the purge and the
        // cap both take from there, and the set answers "is it canceled" at once. A clock set back
        // only delays the purge of the entries behind it (the cap still bounds them)
        private readonly Queue<(Guid JobExternalId, DateTime CanceledAt)> _canceledBeforeStartByAge = new();
        private readonly HashSet<Guid> _canceledBeforeStart = new();
        private readonly ILogger<UnmatchedScanQueueService> _logger;
        private readonly IFileSystemSemanticsResolver _semanticsResolver;
        private readonly TimeProvider _clock;

        // The clock is injectable so a test moves time instead of waiting an hour
        public UnmatchedScanQueueService(
            ILogger<UnmatchedScanQueueService> logger,
            IFileSystemSemanticsResolver semanticsResolver,
            TimeProvider? clock = null)
        {
            _logger = logger;
            _semanticsResolver = semanticsResolver;
            _clock = clock ?? TimeProvider.System;
        }

        private DateTime UtcNow => _clock.GetUtcNow().UtcDateTime;

        public ChannelReader<UnmatchedScanJob> Reader => _channel.Reader;

        public ChannelReader<UnmatchedScanJob> Canceled => _canceled.Reader;

        // Run on every access, not only when a scan starts: otherwise the last scans' results would
        // stay in memory for good once nobody scans again
        private void PurgeExpired()
        {
            var now = UtcNow;
            lock (_enqueueGate)
            {
                // Kept as long as an ended job: a canceled start sent again within that time is refused
                while (_canceledBeforeStartByAge.TryPeek(out var oldest)
                    && oldest.CanceledAt + UnmatchedScanJob.RetainedFor <= now)
                {
                    _canceledBeforeStartByAge.Dequeue();
                    _canceledBeforeStart.Remove(oldest.JobExternalId);
                }
            }

            foreach (var (unmatchedScanJobId, unmatchedScanJob) in _jobs)
            {
                // Under the job's lock: never while UpdateJob or Cancel is finalising it
                lock (unmatchedScanJob)
                {
                    if (unmatchedScanJob.ExpiresAt is not { } expiresAt || expiresAt > now) continue;
                }

                Forget(unmatchedScanJob);
                _lastJobByPath.TryRemove(KeyValuePair.Create(unmatchedScanJob.RootFolderPath, unmatchedScanJobId));
            }
        }

        // Removes a job, and its external id
        private void Forget(UnmatchedScanJob unmatchedScanJob)
        {
            _jobs.TryRemove(KeyValuePair.Create(unmatchedScanJob.Id, unmatchedScanJob));
            _jobIdByJobExternalId.TryRemove(
                KeyValuePair.Create(unmatchedScanJob.JobExternalId, unmatchedScanJob.Id));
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

                // Canceled before it started: the cancel is final, so no job is made nor joined
                if (_canceledBeforeStart.Contains(jobExternalId))
                    throw new UnmatchedScanJobCanceledException(jobExternalId);

                // A queued or running job of the same folder (another tab or browser started it): this
                // start joins it. Checked under its lock, so never on a status a cancel or its end is
                // changing. The job keeps its one external id: the page follows that one
                foreach (var candidateJob in _jobs.Values)
                {
                    if (!AreEquivalentPaths(candidateJob.RootFolderPath, rootFolderPath, rootSemantics)) continue;
                    lock (candidateJob)
                    {
                        if (!UnmatchedScanStatus.IsActive(candidateJob.Status)) continue;
                        _logger.LogInformation(
                            "A new unmatched scan of {Path} joins job {JobId}, which already scans it",
                            rootFolderPath,
                            candidateJob.Id);
                        return candidateJob.JobExternalId;
                    }
                }

                newUnmatchedScanJob = new UnmatchedScanJob
                {
                    RootFolderPath = rootFolderPath,
                    JobExternalId = jobExternalId,
                    // From the queue's clock, which the job's own default (the system's) would ignore
                    EnqueuedAt = UtcNow
                };
                _jobIdByJobExternalId[jobExternalId] = newUnmatchedScanJob.Id;
                _jobs[newUnmatchedScanJob.Id] = newUnmatchedScanJob;
            }
            _logger.LogInformation("Enqueueing unmatched scan job {JobId} for {Path}", newUnmatchedScanJob.Id, rootFolderPath);
            await _channel.Writer.WriteAsync(newUnmatchedScanJob);
            return jobExternalId;
        }

        private static Guid SameFolderJob(
            UnmatchedScanJob unmatchedScanJob,
            Guid jobExternalId,
            string rootFolderPath,
            FileSystemPathSemantics? rootSemantics)
        {
            if (!AreEquivalentPaths(unmatchedScanJob.RootFolderPath, rootFolderPath, rootSemantics))
                throw new UnmatchedScanJobExternalIdConflictException(jobExternalId);
            return unmatchedScanJob.JobExternalId;
        }

        // By the job's own Id: for the tests only (the worker holds its job, a client names it by its
        // external id)
        internal bool TryGetJob(Guid id, out UnmatchedScanJob? job)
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
                if (job.Status == UnmatchedScanStatus.Canceled) return;
                // The end time first, then the status: an ended job only expires once it has one
                if (status is UnmatchedScanStatus.Completed or UnmatchedScanStatus.Failed) job.CompletedAt = UtcNow;
                job.Status = status;
                job.Error = error;
                job.ErrorReason = errorReason;
                if (results != null) job.Results = results;
                if (warnings != null) job.Warnings = warnings;
                if (status == UnmatchedScanStatus.Completed)
                {
                    // The folder's results are now this scan's: the page can no longer show the
                    // previous ones, so their job is dropped (asking about it gives a 404)
                    var hadPreviousUnmatchedScanJob = _lastJobByPath.TryGetValue(job.RootFolderPath, out var previousUnmatchedScanJobId);
                    _lastJobByPath[job.RootFolderPath] = id;
                    if (hadPreviousUnmatchedScanJob && previousUnmatchedScanJobId != id)
                    {
                        _jobs.TryGetValue(previousUnmatchedScanJobId, out replacedUnmatchedScanJob);
                    }
                }
            }
            // Outside this job's lock: Forget takes the replaced job's
            if (replacedUnmatchedScanJob != null) Forget(replacedUnmatchedScanJob);
        }

        public void ForceFailed(Guid unmatchedScanJobId, string error, string errorReason)
        {
            if (!_jobs.TryGetValue(unmatchedScanJobId, out var job)) return;
            // Only the job's lock, and only plain assignments: this runs when UpdateJob has just
            // failed, so it must not depend on whatever made that fail
            lock (job)
            {
                // A job that ended or was canceled meanwhile keeps its status
                if (!UnmatchedScanStatus.IsActive(job.Status)) return;
                // The end time first, then the status: an ended job only expires once it has one
                job.CompletedAt = UtcNow;
                job.Status = UnmatchedScanStatus.Failed;
                job.Error = error;
                job.ErrorReason = errorReason;
            }
        }

        public string Cancel(Guid jobExternalId)
        {
            // Purged first, as on any access: an expired job can't be canceled, nor found
            PurgeExpired();
            UnmatchedScanJob? unmatchedScanJob;
            // Under the gate, as a start: a start that creates the job meanwhile is either seen here
            // (and its job canceled below) or finds this cancel recorded, never runs past it
            lock (_enqueueGate)
            {
                if (!TryResolve(jobExternalId, out unmatchedScanJob) || unmatchedScanJob == null)
                {
                    RecordCancelBeforeStart(jobExternalId);
                    return UnmatchedScanStatus.Canceled;
                }
            }

            lock (unmatchedScanJob)
            {
                // Only an active job is canceled, and once: so it is handed over once, the only
                // event of its cancel
                if (!UnmatchedScanStatus.IsActive(unmatchedScanJob.Status)) return unmatchedScanJob.Status;
                // The hour of retention starts now, although a scan that can't be interrupted (a
                // directory listing) may still run past it: the worker's late writes are dropped
                // (UpdateJob ignores a job the queue no longer has, and a canceled one)
                unmatchedScanJob.CompletedAt = UtcNow;
                unmatchedScanJob.Status = UnmatchedScanStatus.Canceled;
                unmatchedScanJob.RequestCancellation();
            }
            // Unbounded: never full, so never lost
            _canceled.Writer.TryWrite(unmatchedScanJob);
            _logger.LogInformation("Canceled unmatched scan job {JobId}", unmatchedScanJob.Id);
            return UnmatchedScanStatus.Canceled;
        }

        // Called under _enqueueGate. Nothing is announced: there is no job to tell the page about
        private void RecordCancelBeforeStart(Guid jobExternalId)
        {
            // The empty id can never be started (a start refuses it): nothing to remember
            if (jobExternalId == Guid.Empty || !_canceledBeforeStart.Add(jobExternalId)) return;
            if (_canceledBeforeStart.Count > MaxCancelsBeforeStart)
                _canceledBeforeStart.Remove(_canceledBeforeStartByAge.Dequeue().JobExternalId);
            _canceledBeforeStartByAge.Enqueue((jobExternalId, UtcNow));
            _logger.LogInformation("Canceled unmatched scan {JobExternalId} before its job existed", jobExternalId);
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
