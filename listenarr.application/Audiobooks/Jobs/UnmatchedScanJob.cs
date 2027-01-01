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
        // The text of a failure the page reported itself: the server logs hold nothing about a start
        // nobody answered, so the generic text would send the user to look for what isn't there
        public const string StartUnansweredMessage =
            "The server did not answer the start of this scan, even after several tries.";

        public static string? FromInternal(string? error, string? errorReason = null) =>
            string.IsNullOrWhiteSpace(error)
                ? null
                : UnmatchedScanFailureReason.IsReportedByPage(errorReason)
                    ? StartUnansweredMessage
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
        // Only in a record: a newer completed scan of the same folder took the job's place
        public const string Replaced = "Replaced";
        // Only in a record: a completed job the server removed after its retention
        public const string Expired = "Expired";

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
        // The order the queue took the jobs in (the clock may stand still between two): what is "ahead"
        internal long Sequence { get; init; }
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
        // start's own id is kept as a joined id of this job
        public Guid JobExternalId { get; init; }

        // Who started it (the browser id and the tab's session id the start's command carried); null for a
        // start with no browser behind it. A job has one origin, and it never changes
        public JobEventOrigin? Origin { get; init; }
        // Set at its creation: it waits behind another scan. Told with the worker's taking it, so a page can
        // say it was "settled automatically" when nobody answered "Queue my scan"
        public bool WaitedBehindAnotherScan { get; init; }
        // The most joiners (joinedBy) a job keeps, and the most joined ids (live and failed together): a page joins a
        // scan a few times, so this only stops a client from growing the server's memory by joining one running scan
        // with endless origins or ids
        internal const int MaxJoinedIds = 100;

        // The starts that joined it, each once. Under the job's lock, like the fields below
        private readonly List<JobEventOrigin> _joinedBy = [];
        internal JobEventOrigin? AcknowledgedBy { get; set; }
        // The triggeredBy of the latest event queued for it: null when the server made that change itself
        internal JobEventOrigin? LastChangeBy { get; set; }
        // The latest of its events that reached SignalR (one dropped after its retries is not counted)
        internal JobEventId? LatestEventId { get; set; }

        // The external ids of the starts that joined it (never its own): kept as long as the job, and found like its own
        // id (see UnmatchedScanQueueService). Under the job's lock
        private readonly List<Guid> _joinedIds = [];
        // The joined ids whose start gave up (a fail under them): off the scan's lookups, but still counted in the cap,
        // so a join-then-fail loop can't free slots; recorded with the others when the scan is dropped
        private readonly List<Guid> _failedJoinedIds = [];

        // True when the id is kept: there is room (MaxJoinedIds), or it already is. Called under the job's lock
        internal bool TryAddJoinedId(Guid joinedId)
        {
            if (_joinedIds.Contains(joinedId)) return true;
            // A failed id is never attached again, even once its record was forgotten: its tab gave up on it
            if (_failedJoinedIds.Contains(joinedId) || _joinedIds.Count + _failedJoinedIds.Count >= MaxJoinedIds) return false;
            _joinedIds.Add(joinedId);
            return true;
        }

        // A joining tab gave up on its own start: its id stops leading to the scan but keeps its slot. Called under the
        // job's lock
        internal void FailJoinedId(Guid joinedId)
        {
            if (_joinedIds.Remove(joinedId)) _failedJoinedIds.Add(joinedId);
        }

        // Called under the job's lock
        internal List<Guid> FailedJoinedIdsLocked() => _failedJoinedIds.ToList();

        // Called under the job's lock
        internal List<Guid> JoinedIdsLocked() => _joinedIds.ToList();

        // True when the origin was not there yet. Called under the job's lock
        internal bool AddJoinedBy(JobEventOrigin joiningOrigin)
        {
            // Past the cap the join is still answered, but nothing is added: the origins go to every tab in joinedBy
            if (_joinedBy.Contains(joiningOrigin) || _joinedBy.Count >= MaxJoinedIds) return false;
            _joinedBy.Add(joiningOrigin);
            return true;
        }

        // The browser and tab that started it, or one that joined it, compared by both ids as joinedBy is. A job no
        // browser started (the scan-unmatched route's) has no origin, and only a sender with none matches it. Called under the
        // job's lock
        internal bool IsParticipantLocked(JobEventOrigin? sender) =>
            Equals(Origin, sender) || (sender != null && _joinedBy.Contains(sender));

        // Called under the job's lock
        internal UnmatchedScanActors ActorsLocked() => new(Origin, _joinedBy.ToList(), AcknowledgedBy, LastChangeBy);

        // Canceled when the job is stopped from outside, by a cancel or by the page's fail: a queued job is
        // skipped, a running one stops at its next checkpoint
        private readonly CancellationTokenSource _cancellation = new();

        public CancellationToken CancellationToken => _cancellation.Token;

        // The token is canceled when this returns (the worker's checks rely on it), but the callbacks
        // registered on it (the scan's linked token, the kill of a probe process) run on the thread pool,
        // not here: the stop calls this under the queue's gate and the job's lock, which a slow or failing
        // callback must not hold up. The task ends when they have all run, and faults with what they threw
        internal Task RequestCancellation() => _cancellation.CancelAsync();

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
                    JobExternalId,
                    ActorsLocked(),
                    LatestEventId);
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
        Guid JobExternalId,
        UnmatchedScanActors Actors,
        JobEventId? LatestEventId);
}
