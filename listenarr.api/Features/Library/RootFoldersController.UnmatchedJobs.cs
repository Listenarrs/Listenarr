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
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Api.Features.Library;

/// <summary>
/// Starts an unmatched scan. JobExternalId: EXTERNAL, made by the client, not by the server, so never the
/// job's Id nor a trusted identity (see UnmatchedScanJob.JobExternalIds); the same name in the JSON and the
/// front end. The UUID the browser makes for the job, saves before sending the request and knows the
/// job by (status, results, cancel, the completion event); the job's own Id stays on the server.
/// Required: it is the start's idempotency key, so sending the same start again returns the same job
/// instead of a second scan.
/// </summary>
public sealed record UnmatchedScanStartRequest(
    [property: JsonPropertyName("jobExternalId")] Guid? JobExternalId);

public partial class RootFoldersController
{
    private async Task<IActionResult> EnqueueUnmatchedScanAsync(string rootFolderPath, Guid jobExternalId)
    {
        try
        {
            await _unmatchedQueue.EnqueueAsync(rootFolderPath, jobExternalId);
            // The job's first external id is its creator's: any other start joined it while it ran
            // (another tab or browser), which the page offers to keep following or to replace
            if (!_unmatchedQueue.TryFindJob(jobExternalId, out var unmatchedScanJob) || unmatchedScanJob == null)
                return NotFound(new { message = "Scan job not found" });
            var unmatchedScanJobSnapshot = unmatchedScanJob.Snapshot();
            return Ok(new
            {
                jobExternalId = jobExternalId.ToString(),
                joined = unmatchedScanJobSnapshot.JobExternalIds[0] != jobExternalId,
                status = unmatchedScanJobSnapshot.Status,
                enqueuedAt = unmatchedScanJobSnapshot.EnqueuedAt
            });
        }
        catch (UnmatchedScanJobExternalIdConflictException)
        {
            return Conflict(new
            {
                message = "This job external id is already used for another root folder.",
                code = "unmatched_scan_job_external_id_conflict"
            });
        }
        catch (UnmatchedScanTooManyStartsException)
        {
            return StatusCode(StatusCodes.Status429TooManyRequests, new
            {
                message = "Too many starts joined the scan of this root folder.",
                code = "unmatched_scan_too_many_starts"
            });
        }
    }

    /// <summary>
    /// Returns the status and results of an unmatched scan job, found by its job external id.
    /// </summary>
    [HttpGet("unmatched-results/{jobExternalId}")]
    public IActionResult GetUnmatchedResults(Guid jobExternalId)
    {
        if (!_unmatchedQueue.TryFindJob(jobExternalId, out var unmatchedScanJob) || unmatchedScanJob == null)
            return NotFound(new { message = "Scan job not found" });

        var unmatchedScanJobSnapshot = unmatchedScanJob.Snapshot();
        return Ok(new
        {
            jobExternalId = jobExternalId.ToString(),
            status = unmatchedScanJobSnapshot.Status,
            error = UnmatchedScanPublicError.FromInternal(unmatchedScanJobSnapshot.Error),
            errorReason = unmatchedScanJobSnapshot.Status == "Failed"
                ? unmatchedScanJobSnapshot.ErrorReason ?? UnmatchedScanFailureReason.ScanFailed
                : null,
            enqueuedAt = unmatchedScanJobSnapshot.EnqueuedAt,
            completedAt = unmatchedScanJobSnapshot.CompletedAt,
            expiresAt = unmatchedScanJobSnapshot.ExpiresAt,
            warnings = unmatchedScanJobSnapshot.Warnings,
            items = unmatchedScanJobSnapshot.Results ?? []
        });
    }

    /// <summary>
    /// Returns the status of an unmatched scan job, found by its job external id, without its results:
    /// whether the server still has it (404 after a restart, once it expired, or before its start
    /// arrived).
    /// </summary>
    [HttpGet("unmatched-jobs/{jobExternalId}")]
    public IActionResult GetUnmatchedJob(Guid jobExternalId)
    {
        if (!_unmatchedQueue.TryFindJob(jobExternalId, out var unmatchedScanJob) || unmatchedScanJob == null)
            return NotFound(new { message = "Scan job not found" });

        var unmatchedScanJobSnapshot = unmatchedScanJob.Snapshot();
        return Ok(new
        {
            jobExternalId = jobExternalId.ToString(),
            status = unmatchedScanJobSnapshot.Status,
            expiresAt = unmatchedScanJobSnapshot.ExpiresAt
        });
    }

    /// <summary>
    /// Cancels a queued or running unmatched scan job, found by its job external id. A queued job is
    /// skipped; a running one stops at its next checkpoint. A job that already finished keeps its
    /// status.
    /// </summary>
    [HttpPost("unmatched-jobs/{jobExternalId}/cancel")]
    public IActionResult CancelUnmatchedScan(Guid jobExternalId)
    {
        if (!_unmatchedQueue.TryCancel(jobExternalId, out var canceledUnmatchedScanJob) || canceledUnmatchedScanJob == null)
            return NotFound(new { message = "Scan job not found" });

        var canceledUnmatchedScanJobSnapshot = canceledUnmatchedScanJob.Snapshot();
        return Ok(new { jobExternalId = jobExternalId.ToString(), status = canceledUnmatchedScanJobSnapshot.Status });
    }
}
