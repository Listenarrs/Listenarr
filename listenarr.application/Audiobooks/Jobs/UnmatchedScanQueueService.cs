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
    public interface IUnmatchedScanQueueService
    {
        // jobExternalId: EXTERNAL, made by the client, not by the server (see
        // UnmatchedScanJob.JobExternalId): the UUID the page made for the job and knows it by (the
        // job's Id stays on the server), the start's idempotency key. Known for the same folder: that
        // job, never a second run (a held ended job too: it answers `started`, and the
        // page reads its real state at its next status); known for another folder:
        // UnmatchedScanJobExternalIdConflictException. A new id while the folder is queued or scanned
        // joins that scan. Returns the external id of the job the start runs as: its own, or the one
        // of the scan it joined (which the page then follows); never the job's Id. A joining start's
        // id is recorded nowhere: sent again once the joined scan ended, it starts a new scan of the
        // folder (at worst a second scan; the first one's results go stale where they were shown).
        Task<UnmatchedScanStartResult> EnqueueAsync(string rootFolderPath, Guid jobExternalId);
        // What the server remembers of an id it holds no job for (see UnmatchedScanJobRecord)
        bool TryFindRecord(Guid jobExternalId, out UnmatchedScanJobRecord? record);
        // The active job a queued job waits behind (the running one, else the oldest queued ahead of it).
        // status is the job's status in the snapshot the answer is made of: it is never read again, so
        // the answer can't tell a status and a blocker taken at two moments
        UnmatchedScanBlocker? FindBlocker(UnmatchedScanJob unmatchedScanJob, string status);
        // The page gave up on a start the server never answered: the job ends Failed, not Canceled, even
        // if the start arrives later. Answers the status it leaves, as Cancel does
        string Fail(Guid jobExternalId, string reason);
        // By the job's external id only: what a client sends never finds a job by its Id
        bool TryFindJob(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob);
        void UpdateJob(
            Guid id,
            string status,
            List<UnmatchedFileResult>? results = null,
            string? error = null,
            List<string>? warnings = null,
            string? errorReason = null);
        bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? unmatchedScanJob);
        // Every job the server holds, queued, running or ended within the hour (records are not listed),
        // newest first: the page of a browser that did not start them lists them with its own. Each is
        // read as one snapshot under the same gate: consistent with starts, stops and drops, while a
        // worker transition may land between two rows (the page treats each row on its own)
        IReadOnlyList<UnmatchedScanJobListing> ListJobs();
        // The worker's last resort when the Failed write of a job did not go through: the job must
        // not stay active (every later start of its folder would join it, and it would never expire)
        void ForceFailed(Guid unmatchedScanJobId, string error, string errorReason);
        // A cancel is final whenever it arrives, and answers the status it leaves. A queued or running
        // job (found by its external id only) becomes Canceled; a finished one is left as it is and
        // its real status is answered. An id with a record (replaced, expired, failed, canceled) answers
        // the record's status and changes nothing. An id the server knows nothing of (the cancel got
        // there before the start) is recorded Canceled and answers Canceled: a start with it is refused
        // with UnmatchedScanJobEndedException, never run or joined. Records are kept 24 hours, at most
        // 5000 (the oldest dropped first). One job serves every page following it: the one that started
        // it and those that joined it
        string Cancel(Guid jobExternalId);
        ChannelReader<UnmatchedScanJob> Reader { get; }
        // Each job a Cancel or a Fail stops, once, as it is stopped: the worker reaches a queued job only
        // after the jobs before it, and a running one only stops at its next checkpoint, so it
        // announces the stop from here at once (a tab following the job would wait)
        ChannelReader<UnmatchedScanJob> Stopped { get; }
        // Each change of a job a page can't see coming, once, as the queue makes it: a job made (Queued) and
        // taken by the worker (Processing), so a browser that did not start the scan learns of it at its
        // start, and a job dropped as Replaced or Expired (see UnmatchedScanJobChange)
        ChannelReader<UnmatchedScanJobChange> Changes { get; }
        // Returns after one purge pass, once an ended job's hour is up (the next expiresAt among the held
        // jobs, moved by every new end): the caller loops. Expiry is announced at its time, not at the
        // next request
        Task PurgeWhenDueAsync(CancellationToken cancellationToken);
    }

    public partial class UnmatchedScanQueueService : IUnmatchedScanQueueService
    {
        // The ended jobs held at most (the hour of retention is the normal way out). A start drops the
        // folder's ended jobs, so a folder holds at most one: this is only reached with more than this many
        // root folders, a safety net and not a limit a client can hit by starting scans in a loop (the
        // records' cap bounds that). Past it the oldest ended job is dropped as the purge drops it. Active
        // jobs are never counted
        internal const int MaxEndedJobs = 1000;
        private readonly ConcurrentDictionary<Guid, UnmatchedScanJob> _jobs = new();
        // Lock order: _enqueueGate, then a job's lock. Nothing takes them the other way round
        private readonly object _enqueueGate = new();
        private readonly ConcurrentDictionary<Guid, Guid> _jobIdByJobExternalId = new();
        private readonly ConcurrentDictionary<string, Guid> _lastJobByPath = new(StringComparer.Ordinal);
        private readonly Channel<UnmatchedScanJob> _channel = Channel.CreateUnbounded<UnmatchedScanJob>();
        private readonly Channel<UnmatchedScanJob> _stopped = Channel.CreateUnbounded<UnmatchedScanJob>();
        private readonly Channel<UnmatchedScanJobChange> _changes = Channel.CreateUnbounded<UnmatchedScanJobChange>();
        // What became of the ids no job is held for. Guarded by _enqueueGate: a cancel's look-up and its
        // record, a job's removal and its record, and a start's check, are each one step with the
        // creation
        private readonly UnmatchedScanJobRecords _records = new();
        // Guarded by _enqueueGate, where every job is made
        private long _lastSequence;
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

        public ChannelReader<UnmatchedScanJob> Stopped => _stopped.Reader;

        public ChannelReader<UnmatchedScanJobChange> Changes => _changes.Reader;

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
                _records.Add(unmatchedScanJob.JobExternalId, record);
                // Handed over in the same step as the record, so what the announcer tells is what a status
                // answers. Only a drop the page can't see coming: a failed or canceled job's end was announced
                if (record.Status is UnmatchedScanStatus.Replaced or UnmatchedScanStatus.Expired)
                    _changes.Writer.TryWrite(new UnmatchedScanJobChange(unmatchedScanJob.JobExternalId, record.Status, record.ReplacedBy));
            }
        }

        private bool TryResolve(Guid jobExternalId, out UnmatchedScanJob? unmatchedScanJob)
        {
            unmatchedScanJob = null;
            return _jobIdByJobExternalId.TryGetValue(jobExternalId, out var unmatchedScanJobId)
                && _jobs.TryGetValue(unmatchedScanJobId, out unmatchedScanJob);
        }

        public async Task<UnmatchedScanStartResult> EnqueueAsync(string rootFolderPath, Guid jobExternalId)
        {
            if (jobExternalId == Guid.Empty)
                throw new ArgumentException("A job external id cannot be empty.", nameof(jobExternalId));
            PurgeExpired();
            DropEndedJobsBeyondCap();
            var rootSemantics = await ResolvePathSemanticsAsync(rootFolderPath);
            UnmatchedScanJob newUnmatchedScanJob;
            UnmatchedScanBlocker? blockedBy;
            // One start at a time from the check to the new job: two starts of one folder at the
            // same moment (two tabs, a resend) under different ids would otherwise both run
            lock (_enqueueGate)
            {
                // The same start sent again (a retry after a reload): the job it already led to
                if (_jobIdByJobExternalId.TryGetValue(jobExternalId, out var knownUnmatchedScanJobId)
                    && _jobs.TryGetValue(knownUnmatchedScanJobId, out var knownUnmatchedScanJob))
                    return SameFolderJob(knownUnmatchedScanJob, jobExternalId, rootFolderPath, rootSemantics);

                // Canceled, failed, replaced or expired already: that outcome stands, so no job is made nor joined
                if (_records.TryGet(jobExternalId, out var record) && record != null)
                    throw new UnmatchedScanJobEndedException(jobExternalId, record);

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
                        return new UnmatchedScanStartResult(
                            candidateJob.JobExternalId,
                            UnmatchedScanStartOutcome.Joined,
                            new UnmatchedScanBlocker(candidateJob.RootFolderPath, candidateJob.EnqueuedAt));
                    }
                }

                // A job is about to be made (not a join, a resend or a refusal): the folder's earlier
                // scans, all ended since a start of an active folder joins, give way to it now, so a new
                // scan that fails or is canceled leaves the folder with its own outcome only
                ReplaceEndedJobsOfFolder(rootFolderPath, rootSemantics, jobExternalId);
                // Seen before the new job exists, so every active job is ahead of it
                blockedBy = FindBlockerAhead(null);
                newUnmatchedScanJob = new UnmatchedScanJob
                {
                    RootFolderPath = rootFolderPath,
                    JobExternalId = jobExternalId,
                    Sequence = ++_lastSequence,
                    // From the queue's clock, which the job's own default (the system's) would ignore
                    EnqueuedAt = UtcNow
                };
                _jobIdByJobExternalId[jobExternalId] = newUnmatchedScanJob.Id;
                _jobs[newUnmatchedScanJob.Id] = newUnmatchedScanJob;
                // Told before the worker can reach the job (and so before its Processing), in the same step
                // as the job: what the pages are told is what a status answers
                _changes.Writer.TryWrite(new UnmatchedScanJobChange(
                    jobExternalId,
                    UnmatchedScanStatus.Queued,
                    RootFolderPath: rootFolderPath,
                    StartedAt: newUnmatchedScanJob.EnqueuedAt,
                    BlockedBy: blockedBy));
                // Still under the gate, so the worker gets the jobs in the order of their Sequence, the
                // one every blockedBy was told with. Unbounded: the write is synchronous and never refused
                if (!_channel.Writer.TryWrite(newUnmatchedScanJob))
                    throw new InvalidOperationException("The unbounded job channel refused a job.");
            }
            _logger.LogInformation("Enqueueing unmatched scan job {JobId} for {Path}", newUnmatchedScanJob.Id, rootFolderPath);
            return new UnmatchedScanStartResult(
                jobExternalId,
                blockedBy == null ? UnmatchedScanStartOutcome.Started : UnmatchedScanStartOutcome.Queued,
                blockedBy);
        }

        // Called under _enqueueGate (the lock is re-entrant: Forget takes it again, and the records are
        // written with the removal in this same step). Each job's lock is taken briefly, after the gate
        private void ReplaceEndedJobsOfFolder(string rootFolderPath, FileSystemPathSemantics? rootSemantics, Guid replacedBy)
        {
            var replaced = new List<UnmatchedScanJob>();
            foreach (var candidateJob in _jobs.Values)
            {
                if (!AreEquivalentPaths(candidateJob.RootFolderPath, rootFolderPath, rootSemantics)) continue;
                lock (candidateJob)
                {
                    if (!UnmatchedScanStatus.IsActive(candidateJob.Status)) replaced.Add(candidateJob);
                }
            }

            var record = new UnmatchedScanJobRecord(UnmatchedScanStatus.Replaced, replacedBy, null, UtcNow);
            foreach (var replacedJob in replaced)
            {
                Forget(replacedJob, record);
                _lastJobByPath.TryRemove(KeyValuePair.Create(replacedJob.RootFolderPath, replacedJob.Id));
            }
        }

        public bool TryFindRecord(Guid jobExternalId, out UnmatchedScanJobRecord? record)
        {
            PurgeExpired();
            lock (_enqueueGate) return _records.TryGet(jobExternalId, out record);
        }

        // Under the gate, as a start: a job made or ended meanwhile is either seen or not, never half
        public UnmatchedScanBlocker? FindBlocker(UnmatchedScanJob unmatchedScanJob, string status)
        {
            PurgeExpired();
            lock (_enqueueGate)
                return status == UnmatchedScanStatus.Queued ? FindBlockerAhead(unmatchedScanJob) : null;
        }

        // The active job that runs before a job: the one Processing if any, else the oldest queued one
        // ahead of it. A job not made yet (null) has every active job ahead. Called under _enqueueGate
        private UnmatchedScanBlocker? FindBlockerAhead(UnmatchedScanJob? waitingJob)
        {
            UnmatchedScanJob? blocker = null;
            foreach (var candidate in _jobs.Values)
            {
                if (candidate == waitingJob) continue;
                var status = candidate.Snapshot().Status;
                if (status == UnmatchedScanStatus.Processing)
                {
                    // One at a time: a second Processing job can't be, the first seen stands
                    blocker = candidate;
                    break;
                }

                var isAhead = status == UnmatchedScanStatus.Queued
                    && (waitingJob == null || candidate.Sequence < waitingJob.Sequence);
                if (isAhead && (blocker == null || candidate.Sequence < blocker.Sequence)) blocker = candidate;
            }

            return blocker == null ? null : new UnmatchedScanBlocker(blocker.RootFolderPath, blocker.EnqueuedAt);
        }

        // The same start again: its own job, started unless it still waits behind another one
        private UnmatchedScanStartResult SameFolderJob(
            UnmatchedScanJob unmatchedScanJob,
            Guid jobExternalId,
            string rootFolderPath,
            FileSystemPathSemantics? rootSemantics)
        {
            if (!AreEquivalentPaths(unmatchedScanJob.RootFolderPath, rootFolderPath, rootSemantics))
                throw new UnmatchedScanJobExternalIdConflictException(jobExternalId);
            var blockedBy = unmatchedScanJob.Snapshot().Status == UnmatchedScanStatus.Queued
                ? FindBlockerAhead(unmatchedScanJob)
                : null;
            return new UnmatchedScanStartResult(
                unmatchedScanJob.JobExternalId,
                blockedBy == null ? UnmatchedScanStartOutcome.Started : UnmatchedScanStartOutcome.Queued,
                blockedBy);
        }

        // By the job's own Id: for the tests only (the worker holds its job, a client names it by its
        // external id)
        internal bool TryGetJob(Guid id, out UnmatchedScanJob? unmatchedScanJob)
        {
            PurgeExpired();
            return _jobs.TryGetValue(id, out unmatchedScanJob);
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
            if (!_jobs.TryGetValue(id, out var unmatchedScanJob)) return;
            lock (unmatchedScanJob)
            {
                // A canceled job stays canceled, and one the page failed stays failed (its token tells it
                // from a failure of the scan itself): late progress, results or failure are dropped
                if (unmatchedScanJob.Status == UnmatchedScanStatus.Canceled
                    || (unmatchedScanJob.Status == UnmatchedScanStatus.Failed && unmatchedScanJob.CancellationToken.IsCancellationRequested))
                    return;
                // The end time first, then the status: an ended job only expires once it has one
                if (status is UnmatchedScanStatus.Completed or UnmatchedScanStatus.Failed)
                {
                    unmatchedScanJob.CompletedAt = UtcNow;
                    SignalJobEnded();
                }

                // The worker taking a queued job: told once (a repeat finds it Processing already). Under the
                // job's lock only, which the gate never waits for: the write never blocks, nothing is published
                if (status == UnmatchedScanStatus.Processing && unmatchedScanJob.Status == UnmatchedScanStatus.Queued)
                    _changes.Writer.TryWrite(new UnmatchedScanJobChange(
                        unmatchedScanJob.JobExternalId,
                        UnmatchedScanStatus.Processing,
                        RootFolderPath: unmatchedScanJob.RootFolderPath,
                        StartedAt: unmatchedScanJob.EnqueuedAt));
                unmatchedScanJob.Status = status;
                unmatchedScanJob.Error = error;
                unmatchedScanJob.ErrorReason = errorReason;
                if (results != null) unmatchedScanJob.Results = results;
                if (warnings != null) unmatchedScanJob.Warnings = warnings;
                // The folder's saved results are this scan's. No earlier job of the folder can be left to
                // replace: the start that made this job dropped every ended one, and a start of the folder
                // meanwhile joined this job (the start is the only place a folder's jobs are replaced)
                // Only while the job is held: a repeated write for a job already dropped would leave a key
                // nothing removes
                if (status == UnmatchedScanStatus.Completed && _jobs.TryGetValue(id, out var held) && ReferenceEquals(held, unmatchedScanJob))
                    _lastJobByPath[unmatchedScanJob.RootFolderPath] = id;
            }
        }

        public void ForceFailed(Guid unmatchedScanJobId, string error, string errorReason)
        {
            if (!_jobs.TryGetValue(unmatchedScanJobId, out var unmatchedScanJob)) return;
            // Only the job's lock, and only plain assignments: this runs when UpdateJob has just
            // failed, so it must not depend on whatever made that fail
            lock (unmatchedScanJob)
            {
                // A job that ended or was canceled meanwhile keeps its status
                if (!UnmatchedScanStatus.IsActive(unmatchedScanJob.Status)) return;
                // The end time first, then the status: an ended job only expires once it has one
                unmatchedScanJob.CompletedAt = UtcNow;
                SignalJobEnded();
                unmatchedScanJob.Status = UnmatchedScanStatus.Failed;
                unmatchedScanJob.Error = error;
                unmatchedScanJob.ErrorReason = errorReason;
            }
        }

        public bool TryGetLastJobForPath(string rootFolderPath, out UnmatchedScanJob? unmatchedScanJob)
        {
            unmatchedScanJob = null;
            PurgeExpired();
            if (!_lastJobByPath.TryGetValue(rootFolderPath, out var jobId)) return false;
            return _jobs.TryGetValue(jobId, out unmatchedScanJob);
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
