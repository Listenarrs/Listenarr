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
using System.Text.Json.Serialization;
using Listenarr.Application.Realtime.JobEvents;

namespace Listenarr.Application.Audiobooks.Jobs
{
    // The commands and queries of the UnmatchedScan job type, as the job event service takes them: typed
    // requests with their own fields, and typed answers. The API description lists these classes

    // start: the scan UUID is the start's idempotency key, made by the page (see UnmatchedScanJob.JobExternalId)
    public sealed record UnmatchedScanStartCommand(
        [property: JsonPropertyName("rootFolderId")] int RootFolderId,
        [property: JsonPropertyName("jobExternalId")] Guid JobExternalId);

    public sealed record UnmatchedScanCancelCommand(
        [property: JsonPropertyName("jobExternalId")] Guid JobExternalId);

    // fail: the page reports a scan as failed, with a reason code it may send (UnmatchedScanFailureReason.StartUnanswered)
    public sealed record UnmatchedScanFailCommand(
        [property: JsonPropertyName("jobExternalId")] Guid JobExternalId,
        [property: JsonPropertyName("reason")] string Reason);

    // acknowledge: "Queue my scan"
    public sealed record UnmatchedScanAcknowledgeCommand(
        [property: JsonPropertyName("jobExternalId")] Guid JobExternalId);

    public sealed record UnmatchedScanListQuery;

    public sealed record UnmatchedScanStatusQuery(
        [property: JsonPropertyName("jobExternalId")] Guid JobExternalId);

    // results: a scan's results by its external id (what the unmatched-results route answers too)
    public sealed record UnmatchedScanResultsQuery(
        [property: JsonPropertyName("jobExternalId")] Guid JobExternalId);

    // folderResults: a folder's saved results (the last completed scan's) and its latest scan
    public sealed record UnmatchedScanFolderResultsQuery(
        [property: JsonPropertyName("rootFolderId")] int RootFolderId);

    // The scan that keeps a start from running now: where it is, since when it is in the queue, and its status (Queued or
    // Processing; Canceled or Failed while the worker is still inside a scan that ended)
    public sealed record UnmatchedScanBlockerResponse(
        [property: JsonPropertyName("rootFolderPath")] string RootFolderPath,
        [property: JsonPropertyName("startedAt")] DateTime StartedAt,
        [property: JsonPropertyName("status")] string Status)
    {
        public static UnmatchedScanBlockerResponse? From(UnmatchedScanBlocker? blocker) =>
            blocker == null ? null : new UnmatchedScanBlockerResponse(blocker.RootFolderPath, blocker.StartedAt, blocker.Status);
    }

    // What every answer about a scan carries: its external id, the latest event of it that was sent, and who
    // acted (origin, joinedBy, acknowledgedBy, lastChangeBy). A field with nothing is null, never left out
    public abstract class UnmatchedScanJobResponse
    {
        protected UnmatchedScanJobResponse(Guid jobExternalId, UnmatchedScanActors actors, JobEventId? latestEventId)
        {
            JobExternalId = jobExternalId;
            EventId = latestEventId?.ToString();
            Origin = actors.Origin;
            JoinedBy = actors.JoinedBy;
            AcknowledgedBy = actors.AcknowledgedBy;
            LastChangeBy = actors.LastChangeBy;
        }

        [JsonPropertyName("jobExternalId")]
        public Guid JobExternalId { get; }

        [JsonPropertyName("eventId"), JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public string? EventId { get; }

        [JsonPropertyName("origin"), JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public JobEventOrigin? Origin { get; }

        [JsonPropertyName("joinedBy"), JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public IReadOnlyList<JobEventOrigin> JoinedBy { get; }

        [JsonPropertyName("acknowledgedBy"), JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public JobEventOrigin? AcknowledgedBy { get; }

        [JsonPropertyName("lastChangeBy"), JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public JobEventOrigin? LastChangeBy { get; }
    }

    // outcome is started, queued or joined (see UnmatchedScanStartOutcome); jobExternalId names the scan the start
    // runs as: its own, or the one it joined
    public sealed class UnmatchedScanStartResponse(
        Guid jobExternalId,
        UnmatchedScanActors actors,
        JobEventId? latestEventId,
        string outcome,
        UnmatchedScanBlockerResponse? blockedBy) : UnmatchedScanJobResponse(jobExternalId, actors, latestEventId)
    {
        [JsonPropertyName("outcome")]
        public string Outcome { get; } = outcome;

        [JsonPropertyName("blockedBy")]
        public UnmatchedScanBlockerResponse? BlockedBy { get; } = blockedBy;
    }

    // cancel and fail: the status the scan is left in
    public sealed class UnmatchedScanStopResponse(
        Guid jobExternalId,
        UnmatchedScanActors actors,
        JobEventId? latestEventId,
        string status) : UnmatchedScanJobResponse(jobExternalId, actors, latestEventId)
    {
        [JsonPropertyName("status")]
        public string Status { get; } = status;
    }

    // acknowledgement is recorded, alreadyRecorded or notWaiting
    public sealed class UnmatchedScanAcknowledgeResponse(
        Guid jobExternalId,
        UnmatchedScanActors actors,
        JobEventId? latestEventId,
        string status,
        string acknowledgement) : UnmatchedScanJobResponse(jobExternalId, actors, latestEventId)
    {
        public const string RecordedAnswer = "recorded";
        public const string AlreadyRecordedAnswer = "alreadyRecorded";
        public const string NotWaitingAnswer = "notWaiting";

        [JsonPropertyName("status")]
        public string Status { get; } = status;

        [JsonPropertyName("acknowledgement")]
        public string Acknowledgement { get; } = acknowledgement;
    }

    // A scan the server holds, in the list: never its results nor the job's own Id (itemCount is how many results
    // a completed scan has)
    public sealed class UnmatchedScanListedJobResponse(
        UnmatchedScanJobListing listing) : UnmatchedScanJobResponse(listing.JobExternalId, listing.Actors, listing.LatestEventId)
    {
        [JsonPropertyName("rootFolderPath")]
        public string RootFolderPath { get; } = listing.RootFolderPath;

        [JsonPropertyName("status")]
        public string Status { get; } = listing.Status;

        [JsonPropertyName("enqueuedAt")]
        public DateTime EnqueuedAt { get; } = listing.EnqueuedAt;

        [JsonPropertyName("completedAt")]
        public DateTime? CompletedAt { get; } = listing.CompletedAt;

        [JsonPropertyName("expiresAt")]
        public DateTime? ExpiresAt { get; } = listing.ExpiresAt;

        [JsonPropertyName("itemCount")]
        public int? ItemCount { get; } = listing.ItemCount;

        [JsonPropertyName("errorReason")]
        public string? ErrorReason { get; } = listing.ErrorReason;

        [JsonPropertyName("blockedBy")]
        public UnmatchedScanBlockerResponse? BlockedBy { get; } = UnmatchedScanBlockerResponse.From(listing.BlockedBy);
    }

    // latestEventId is the type's last queued event, whatever scan it was about (null while there is none since the
    // boot); a resynced tab follows from it
    public sealed record UnmatchedScanListResponse(
        [property: JsonPropertyName("jobs")] IReadOnlyList<UnmatchedScanListedJobResponse> Jobs,
        [property: JsonPropertyName("latestEventId"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? LatestEventId,
        [property: JsonPropertyName("bootTimestamp")] long BootTimestamp,
        [property: JsonPropertyName("eventReplayLimit")] int EventReplayLimit);

    // A scan the server holds or remembers, without its results: where it stands, and what it waits behind
    public sealed class UnmatchedScanStatusResponse(
        Guid jobExternalId,
        UnmatchedScanActors actors,
        JobEventId? latestEventId,
        string status) : UnmatchedScanJobResponse(jobExternalId, actors, latestEventId)
    {
        [JsonPropertyName("status")]
        public string Status { get; } = status;

        [JsonPropertyName("expiresAt")]
        public DateTime? ExpiresAt { get; init; }

        [JsonPropertyName("blockedBy")]
        public UnmatchedScanBlockerResponse? BlockedBy { get; init; }

        [JsonPropertyName("errorReason")]
        public string? ErrorReason { get; init; }

        [JsonPropertyName("replacedBy")]
        public Guid? ReplacedBy { get; init; }

        [JsonPropertyName("ended")]
        public UnmatchedScanEnd? Ended { get; init; }

        // For an id that joined a scan: the scan it led to
        [JsonPropertyName("scanJobExternalId"), JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public Guid? ScanJobExternalId { get; init; }
    }

    // A scan's status and results; none, with what became of it, for a scan the server no longer holds
    public sealed class UnmatchedScanResultsResponse(
        Guid jobExternalId,
        UnmatchedScanActors actors,
        JobEventId? latestEventId,
        string status,
        IReadOnlyList<UnmatchedFileResult> items) : UnmatchedScanJobResponse(jobExternalId, actors, latestEventId)
    {
        [JsonPropertyName("status")]
        public string Status { get; } = status;

        // For an id that joined a scan: the scan it led to
        [JsonPropertyName("scanJobExternalId"), JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public Guid? ScanJobExternalId { get; init; }

        [JsonPropertyName("error")]
        public string? Error { get; init; }

        [JsonPropertyName("errorReason")]
        public string? ErrorReason { get; init; }

        [JsonPropertyName("replacedBy")]
        public Guid? ReplacedBy { get; init; }

        [JsonPropertyName("enqueuedAt")]
        public DateTime? EnqueuedAt { get; init; }

        [JsonPropertyName("completedAt")]
        public DateTime? CompletedAt { get; init; }

        [JsonPropertyName("expiresAt")]
        public DateTime? ExpiresAt { get; init; }

        [JsonPropertyName("warnings")]
        public IReadOnlyList<string> Warnings { get; init; } = [];

        [JsonPropertyName("items")]
        public IReadOnlyList<UnmatchedFileResult> Items { get; } = items;
    }

    // A folder's saved results (items the library has not taken since) and the folder's latest scan, if the server
    // still holds one
    public sealed record UnmatchedScanFolderResultsResponse(
        [property: JsonPropertyName("rootFolderId")] int RootFolderId,
        [property: JsonPropertyName("lastScannedAt")] DateTime? LastScannedAt,
        [property: JsonPropertyName("warnings")] IReadOnlyList<string> Warnings,
        [property: JsonPropertyName("items")] IReadOnlyList<UnmatchedFileResult> Items,
        [property: JsonPropertyName("latestScan"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] UnmatchedScanStatusResponse? LatestScan);

    // The codes of the refusals of this job type
    public static class UnmatchedScanErrorCodes
    {
        public const string RootFolderNotFound = "root_folder_not_found";
        public const string RootFolderScanUnavailable = "root_folder_scan_unavailable";
        public const string JobEnded = "job_ended";
    }
}
