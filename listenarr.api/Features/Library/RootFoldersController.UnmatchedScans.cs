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
/// job by (its results, the job events); the job's own Id stays on the server.
/// Required: it is the start's idempotency key, so sending the same start again returns the same job
/// instead of a second scan. The answer's jobExternalId names the scan the start runs as: this UUID, or,
/// when the folder is already being scanned (another tab or browser), that scan's UUID, which the page
/// then follows (this UUID is kept as an id of that scan while it is held). This endpoint cannot tell a resend from a first
/// send, so a start whose id is already known is answered as a resend.
/// </summary>
public sealed record UnmatchedScanStartRequest(
    [property: JsonPropertyName("jobExternalId")] Guid? JobExternalId);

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
    // The unmatched-scan routes answer through the handler the job event service uses too: no browser is behind
    // them, so no origin. Listing, following, canceling and failing scans go through the job events only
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
}
