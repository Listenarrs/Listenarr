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
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Api.Features.Library;

/// <summary>
/// Starts an unmatched scan. JobExternalId: EXTERNAL, made by the client, not by the server, so never the
/// job's Id nor a trusted identity (see UnmatchedScanJob.JobExternalId); the same name in the JSON and the
/// front end. The UUID the browser makes for the job, saves before sending the request and knows the
/// job by (status, results, cancel, the completion event); the job's own Id stays on the server.
/// Required: it is the start's idempotency key, so sending the same start again returns the same job
/// instead of a second scan. The answer's jobExternalId names the scan the start runs as: this UUID, or,
/// when the folder is already being scanned (another tab or browser), that scan's UUID, which the page
/// then follows (this UUID is kept as an id of that scan while it is held). This endpoint cannot tell a resend from a first
/// send, so a start whose id is already known is answered as a resend.
/// </summary>
public sealed record UnmatchedScanStartRequest(
    [property: JsonPropertyName("jobExternalId")] Guid? JobExternalId);

/// <summary>
/// What the page sends when the server never answered its start (after every try): the code of why.
/// </summary>
public sealed record UnmatchedScanFailRequest(
    [property: JsonPropertyName("reason")] string? Reason);

// The active scan that keeps a start from running now: where it is, and since when it is in the queue
public sealed record UnmatchedScanBlockerAnswer(
    [property: JsonPropertyName("rootFolderPath")] string RootFolderPath,
    [property: JsonPropertyName("startedAt")] DateTime StartedAt)
{
    public static UnmatchedScanBlockerAnswer? From(UnmatchedScanBlockerResponse? blocker) =>
        blocker == null ? null : new UnmatchedScanBlockerAnswer(blocker.RootFolderPath, blocker.StartedAt);
}

// How a start went: outcome is started, queued or joined (see UnmatchedScanStartOutcome)
public sealed record UnmatchedScanStartAnswer(
    [property: JsonPropertyName("jobExternalId")] string JobExternalId,
    [property: JsonPropertyName("outcome")] string Outcome,
    [property: JsonPropertyName("blockedBy"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] UnmatchedScanBlockerAnswer? BlockedBy);

// A job the server holds, asked without its results: where it stands, and what it waits behind
public sealed record UnmatchedScanJobStatusAnswer(
    [property: JsonPropertyName("jobExternalId")] string JobExternalId,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("expiresAt")] DateTime? ExpiresAt,
    [property: JsonPropertyName("blockedBy"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] UnmatchedScanBlockerAnswer? BlockedBy,
    [property: JsonPropertyName("errorReason"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ErrorReason = null,
    [property: JsonPropertyName("replacedBy"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReplacedBy = null);

// A job in the list of the jobs the server holds: its status answer plus where it is and when it began, never
// its results nor the job's own Id (itemCount is how many results a completed job has)
public sealed record UnmatchedScanListedJobAnswer(
    [property: JsonPropertyName("jobExternalId")] string JobExternalId,
    [property: JsonPropertyName("rootFolderPath")] string RootFolderPath,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("enqueuedAt")] DateTime EnqueuedAt,
    [property: JsonPropertyName("completedAt"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTime? CompletedAt,
    [property: JsonPropertyName("expiresAt"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] DateTime? ExpiresAt,
    [property: JsonPropertyName("itemCount"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? ItemCount,
    [property: JsonPropertyName("errorReason"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ErrorReason,
    [property: JsonPropertyName("blockedBy"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] UnmatchedScanBlockerAnswer? BlockedBy)
{
    public static UnmatchedScanListedJobAnswer From(UnmatchedScanListedJobResponse listedJob) =>
        new(
            listedJob.JobExternalId.ToString(),
            listedJob.RootFolderPath,
            listedJob.Status,
            listedJob.EnqueuedAt,
            listedJob.CompletedAt,
            listedJob.ExpiresAt,
            listedJob.ItemCount,
            listedJob.ErrorReason,
            UnmatchedScanBlockerAnswer.From(listedJob.BlockedBy));
}

// The results of a job the server no longer holds: none, with what became of it
public sealed record UnmatchedScanEndedResultsAnswer(
    [property: JsonPropertyName("jobExternalId")] string JobExternalId,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("replacedBy"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReplacedBy,
    [property: JsonPropertyName("errorReason"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ErrorReason,
    [property: JsonPropertyName("items")] IReadOnlyList<UnmatchedFileResult> Items);

// The 409 of a start whose id already ended
public sealed record UnmatchedScanEndedConflict(
    [property: JsonPropertyName("message")] string Message,
    [property: JsonPropertyName("code")] string Code,
    [property: JsonPropertyName("jobExternalId")] string JobExternalId,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("replacedBy"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ReplacedBy,
    [property: JsonPropertyName("errorReason"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ErrorReason);

public partial class RootFoldersController
{
    // The old unmatched-scan endpoints answer what they always did, through the handler the job event service
    // uses too: no browser is behind them, so no origin
    private IActionResult AnswerUnmatchedStart(JobHandlerResult start, Guid jobExternalId)
    {
        if (start.Body is UnmatchedScanStartResponse started)
            return Ok(new UnmatchedScanStartAnswer(
                started.JobExternalId.ToString(),
                started.Outcome,
                UnmatchedScanBlockerAnswer.From(started.BlockedBy)));
        var error = (JobEventError)start.Body;
        return error.Code switch
        {
            UnmatchedScanErrorCodes.RootFolderNotFound => NotFound(new { message = "Root folder not found" }),
            UnmatchedScanErrorCodes.RootFolderScanUnavailable => Conflict(new { message = error.Message, code = "root_folder_scan_unavailable" }),
            // Canceled, failed, replaced or expired already: that stands, the start is not run
            UnmatchedScanErrorCodes.JobEnded => Conflict(new UnmatchedScanEndedConflict(
                error.Message,
                "unmatched_scan_job_ended",
                jobExternalId.ToString(),
                (string)error.Details!["status"]!,
                (error.Details["replacedBy"] as Guid?)?.ToString(),
                error.Details["errorReason"] as string)),
            // The handler's own message: another folder's id, or an id that led to a scan that ended
            _ => Conflict(new
            {
                message = error.Message,
                code = "unmatched_scan_job_external_id_conflict"
            }),
        };
    }

    /// <summary>
    /// Returns the status and results of an unmatched scan job, found by its job external id.
    /// </summary>
    [HttpGet("unmatched-results/{jobExternalId}")]
    public IActionResult GetUnmatchedResults(Guid jobExternalId)
    {
        if (_unmatchedScans.Results(jobExternalId).Body is not UnmatchedScanResultsResponse results)
            return NotFound(new { message = "Scan job not found" });
        // A job the server no longer holds: what became of it, and no results
        if (results.EnqueuedAt == null)
            return Ok(new UnmatchedScanEndedResultsAnswer(
                jobExternalId.ToString(),
                results.Status,
                results.ReplacedBy?.ToString(),
                results.ErrorReason,
                []));
        return Ok(new
        {
            jobExternalId = jobExternalId.ToString(),
            status = results.Status,
            error = results.Error,
            errorReason = results.ErrorReason,
            enqueuedAt = results.EnqueuedAt,
            completedAt = results.CompletedAt,
            expiresAt = results.ExpiresAt,
            warnings = results.Warnings,
            items = results.Items
        });
    }

    /// <summary>
    /// Lists the scan jobs the server holds (queued, running, or ended within the hour), newest first, without
    /// their results: what a browser that did not start them lists with its own. Records of dropped jobs
    /// are not listed. A route of its own: it never matches <c>unmatched-jobs/{jobExternalId}</c>.
    /// </summary>
    [HttpGet("unmatched-jobs")]
    public IActionResult GetUnmatchedJobs() =>
        Ok(((UnmatchedScanListResponse)_unmatchedScans.List().Body).Jobs.Select(UnmatchedScanListedJobAnswer.From).ToList());

    /// <summary>
    /// Returns the status of an unmatched scan job, found by its job external id, without its results:
    /// what the server holds or remembers of it (a record for 24 hours once it was dropped; 404 only
    /// for an id it has no trace of: after a restart, or before its start arrived).
    /// </summary>
    [HttpGet("unmatched-jobs/{jobExternalId}")]
    public IActionResult GetUnmatchedJob(Guid jobExternalId)
    {
        if (_unmatchedScans.Status(jobExternalId).Body is not UnmatchedScanStatusResponse status)
            return NotFound(new { message = "Scan job not found" });
        return Ok(new UnmatchedScanJobStatusAnswer(
            jobExternalId.ToString(),
            status.Status,
            status.ExpiresAt,
            UnmatchedScanBlockerAnswer.From(status.BlockedBy),
            status.ErrorReason,
            status.ReplacedBy?.ToString()));
    }

    /// <summary>
    /// Cancels a queued or running unmatched scan job, found by its job external id. A queued job is
    /// skipped; a running one stops at its next checkpoint. A job that already finished keeps its
    /// status. An id no job has yet (the cancel arrived before its start) is canceled for good: always
    /// 200 with the status, and a start with that id is refused with a 409.
    /// </summary>
    [HttpPost("unmatched-jobs/{jobExternalId}/cancel")]
    public IActionResult CancelUnmatchedScan(Guid jobExternalId) =>
        Ok(new { jobExternalId = jobExternalId.ToString(), status = ((UnmatchedScanStopResponse)_unmatchedScans.Cancel(jobExternalId, null).Body).Status });

    /// <summary>
    /// Fails an unmatched scan job the page gave up on: its start was never answered after every try.
    /// The job ends Failed, not Canceled, even if the start reaches the server later. The reason is a
    /// code the page may send (<see cref="UnmatchedScanFailureReason.IsReportedByPage"/>), else 400.
    /// Always 200 with the status the job leaves, as a cancel.
    /// </summary>
    [HttpPost("unmatched-jobs/{jobExternalId}/fail")]
    public IActionResult FailUnmatchedScan(Guid jobExternalId, [FromBody] UnmatchedScanFailRequest? request)
    {
        var answered = _unmatchedScans.Fail(jobExternalId, request?.Reason, null);
        // This endpoint has no browser behind it, so it can fail only a scan no browser started: a participant's scan
        // is refused as on the job event service
        if (answered.Status == StatusCodes.Status403Forbidden)
            return StatusCode(StatusCodes.Status403Forbidden, new { message = ((JobEventError)answered.Body).Message, code = JobEventErrorCodes.NotAParticipant });
        if (answered.Body is not UnmatchedScanStopResponse failed)
            return BadRequest(new { message = "A fail needs a known reason.", code = "unmatched_scan_fail_reason_invalid" });
        return Ok(new { jobExternalId = jobExternalId.ToString(), status = failed.Status });
    }
}
