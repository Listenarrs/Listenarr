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
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Domain.Common;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Audiobooks.Jobs
{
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
        // What became of the ids no job is held for. Guarded by _enqueueGate: a cancel's look-up and its
        // record, a job's removal and its record, and a start's check, are each one step with the
        // creation
        private readonly UnmatchedScanJobRecords _records = new();
        // Guarded by _enqueueGate, where every job is made
        private long _lastSequence;
        // The job the one worker is inside (set when it takes it, cleared by ReleaseWorker). Written under a job's
        // lock and read under the gate, so a plain volatile reference
        private volatile UnmatchedScanJob? _workerJob;
        private readonly ILogger<UnmatchedScanQueueService> _logger;
        private readonly IFileSystemSemanticsResolver _semanticsResolver;
        private readonly TimeProvider _clock;
        private readonly IJobEventQueue _jobEvents;

        // The clock is injectable so a test moves time instead of waiting an hour. jobEvents: where every
        // change of a job is queued as an event, at the point where it changes; without one (a test that
        // does not look at the events) the events are discarded
        public UnmatchedScanQueueService(
            ILogger<UnmatchedScanQueueService> logger,
            IFileSystemSemanticsResolver semanticsResolver,
            TimeProvider? clock = null,
            IJobEventQueue? jobEvents = null)
        {
            _logger = logger;
            _semanticsResolver = semanticsResolver;
            _clock = clock ?? TimeProvider.System;
            _jobEvents = jobEvents ?? DiscardingJobEventQueue.Instance;
        }

        private DateTime UtcNow => _clock.GetUtcNow().UtcDateTime;

        public ChannelReader<UnmatchedScanJob> Reader => _channel.Reader;

        public async Task<UnmatchedScanStartResult> EnqueueAsync(string rootFolderPath, Guid jobExternalId, JobEventOrigin? origin = null, bool resend = false)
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
                // The id of a scan the server holds, its own or one a joining start left: answered by what became
                // of that scan and by whether this is the first send or a resend (see AnswerKnownJob)
                if (_jobIdByJobExternalId.TryGetValue(jobExternalId, out var knownUnmatchedScanJobId)
                    && _jobs.TryGetValue(knownUnmatchedScanJobId, out var knownUnmatchedScanJob))
                    return AnswerKnownJob(knownUnmatchedScanJob, jobExternalId, rootFolderPath, rootSemantics, resend);

                // Canceled, failed, replaced or expired already: that outcome stands, so no job is made nor joined
                if (_records.TryGet(jobExternalId, out var record) && record != null)
                    throw new UnmatchedScanJobEndedException(jobExternalId, record);

                // Nothing is known of the id: a resend means its first send never arrived, so this one is the first
                if (resend)
                    _logger.LogInformation(
                        "The resent start of {JobExternalId} finds nothing of its first send, which never arrived: it is handled as the first send",
                        jobExternalId);

                // A queued or running job of the same folder (another tab or browser started it): this
                // start joins it. Checked under its lock, so never on a status a cancel or its end is
                // changing. The job keeps its one external id: the page follows that one
                foreach (var candidateJob in _jobs.Values)
                {
                    if (!AreEquivalentPaths(candidateJob.RootFolderPath, rootFolderPath, rootSemantics)) continue;
                    lock (candidateJob)
                    {
                        if (!UnmatchedScanStatus.IsActive(candidateJob.Status)) continue;
                        // The joining start is told apart from the origin by its own browser and tab,
                        // and the joiner is told to the tabs with an event of its own, naming it. Only a new joiner:
                        // the same tab sending again changes nothing
                        if (origin != null && candidateJob.AddJoinedBy(origin))
                            AnnounceChange(
                                candidateJob,
                                new UnmatchedScanJobChange(
                                    candidateJob.JobExternalId,
                                    candidateJob.Status,
                                    RootFolderPath: candidateJob.RootFolderPath,
                                    StartedAt: candidateJob.EnqueuedAt),
                                origin);
                        // The joining start's id is kept as an id of the scan it joined, so its resend is answered
                        // with that scan, or with how it ended, and never starts another one
                        KeepJoinedId(candidateJob, jobExternalId);
                        _logger.LogInformation(
                            "A new unmatched scan of {Path} joins job {JobId}, which already scans it",
                            rootFolderPath,
                            candidateJob.Id);
                        return new UnmatchedScanStartResult(
                            candidateJob.JobExternalId,
                            UnmatchedScanStartOutcome.Joined,
                            BlockerOf(candidateJob),
                            candidateJob.ActorsLocked(),
                            candidateJob.LatestEventId);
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
                    Origin = origin,
                    WaitedBehindAnotherScan = blockedBy != null,
                    Sequence = ++_lastSequence,
                    // From the queue's clock, which the job's own default (the system's) would ignore
                    EnqueuedAt = UtcNow
                };
                _jobIdByJobExternalId[jobExternalId] = newUnmatchedScanJob.Id;
                _jobs[newUnmatchedScanJob.Id] = newUnmatchedScanJob;
                // Told before the worker can reach the job (and so before its Processing), in the same step
                // as the job: what the pages are told is what a status answers
                lock (newUnmatchedScanJob)
                {
                    AnnounceChange(
                        newUnmatchedScanJob,
                        new UnmatchedScanJobChange(
                            jobExternalId,
                            UnmatchedScanStatus.Queued,
                            RootFolderPath: rootFolderPath,
                            StartedAt: newUnmatchedScanJob.EnqueuedAt,
                            BlockedBy: blockedBy),
                        origin);
                }

                // Still under the gate, so the worker gets the jobs in the order of their Sequence, the
                // one every blockedBy was told with. Unbounded: the write is synchronous and never refused
                if (!_channel.Writer.TryWrite(newUnmatchedScanJob))
                    throw new InvalidOperationException("The unbounded job channel refused a job.");
            }
            _logger.LogInformation("Enqueueing unmatched scan job {JobId} for {Path}", newUnmatchedScanJob.Id, rootFolderPath);
            var created = newUnmatchedScanJob.Snapshot();
            return new UnmatchedScanStartResult(
                jobExternalId,
                blockedBy == null ? UnmatchedScanStartOutcome.Started : UnmatchedScanStartOutcome.Queued,
                blockedBy,
                created.Actors,
                created.LatestEventId);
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

        public void ReleaseWorker(Guid unmatchedScanJobId)
        {
            var running = _workerJob;
            if (running != null && running.Id == unmatchedScanJobId)
                _ = Interlocked.CompareExchange(ref _workerJob, null, running);
        }

        public UnmatchedScanFound Find(Guid jobExternalId)
        {
            PurgeExpired();
            // Under the gate: the job is seen whole or not at all, and the record it falls back to is the one the drop made
            lock (_enqueueGate)
            {
                if (TryResolve(jobExternalId, out var unmatchedScanJob) && unmatchedScanJob != null)
                    return new UnmatchedScanFound(unmatchedScanJob, null, null);
                if (!_records.TryGet(jobExternalId, out var record) || record == null)
                    return new UnmatchedScanFound(null, null, null);
                JobEventId? scanLatestEventId = null;
                if (record.ScanJobExternalId is { } scanId && TryResolve(scanId, out var scan) && scan != null)
                    lock (scan) scanLatestEventId = scan.LatestEventId;
                return new UnmatchedScanFound(null, record, scanLatestEventId);
            }
        }

        // Under the gate, as a start: a job made or ended meanwhile is either seen or not, never half. Purges nothing:
        // its callers have just read the job (and purged) in the same request
        public UnmatchedScanBlocker? FindBlocker(UnmatchedScanJob unmatchedScanJob, string status)
        {
            lock (_enqueueGate)
                return status == UnmatchedScanStatus.Queued ? FindBlockerAhead(unmatchedScanJob) : null;
        }

        // The active job that runs before a job: the one Processing if any, else the oldest queued one
        // ahead of it; with none, the ended job the worker is still inside. A job not made yet (null) has every active job
        // ahead. Called under _enqueueGate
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

            if (blocker != null) return BlockerOf(blocker);
            // Nothing active is ahead: the job the worker is still inside blocks the scans behind it, whatever the page was
            // told about it. A canceled scan is Canceled (and may be dropped for a newer scan of its folder) while the worker
            // still lists its folder, which can't be interrupted; the next scan is queued behind it, with blockedBy, and
            // settled like any queued start once the worker takes it. It only comes after the active jobs: a scan that
            // really waits ahead (another browser's) is what a start asks its page about, and an ended blocker asks nothing
            var running = _workerJob;
            return running != null && running != waitingJob ? BlockerOf(running) : null;
        }

        // What a page is told about the scan a start waits behind or joined: where it is, since when, and the status it has
        // now (the worker's job may be Canceled or Failed already, still being listed), read under the job's lock
        private static UnmatchedScanBlocker BlockerOf(UnmatchedScanJob unmatchedScanJob)
        {
            lock (unmatchedScanJob)
                return new UnmatchedScanBlocker(unmatchedScanJob.RootFolderPath, unmatchedScanJob.EnqueuedAt, unmatchedScanJob.Status);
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
                var wasActive = UnmatchedScanStatus.IsActive(unmatchedScanJob.Status);
                // The worker taking a queued job: told once (a repeat finds it Processing already)
                var tookTheJob = status == UnmatchedScanStatus.Processing && unmatchedScanJob.Status == UnmatchedScanStatus.Queued;
                // The end time first, then the status: an ended job only expires once it has one
                if (status is UnmatchedScanStatus.Completed or UnmatchedScanStatus.Failed)
                {
                    unmatchedScanJob.CompletedAt = UtcNow;
                    SignalJobEnded();
                }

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

                // Last, so a page that reads the folder's results on this event finds them there. Under the job's
                // lock only, which the gate never waits for: queuing never blocks, nothing is sent here. Each is
                // the server's own change, so no triggeredBy
                if (tookTheJob) _workerJob = unmatchedScanJob;
                if (tookTheJob) AnnounceTaken(unmatchedScanJob);
                else if (wasActive && (status is UnmatchedScanStatus.Completed or UnmatchedScanStatus.Failed))
                    AnnounceEnded(unmatchedScanJob, null);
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
                AnnounceEnded(unmatchedScanJob, null);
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
