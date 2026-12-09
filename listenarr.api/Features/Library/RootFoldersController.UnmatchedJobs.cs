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
/// Starts an unmatched scan. FallbackUUID: a UUID the browser made and saved before sending the
/// request, to find the job (status, cancel) when the answer, the job's own id, is lost; sending it
/// again returns the same job instead of a second scan.
/// </summary>
public sealed record UnmatchedScanStartRequest(
    [property: JsonPropertyName("fallbackUUID")] Guid? FallbackUUID);

public partial class RootFoldersController
{
    private async Task<IActionResult> EnqueueUnmatchedScanAsync(string rootFolderPath, Guid? fallbackUUID)
    {
        try
        {
            var jobId = await _unmatchedQueue.EnqueueAsync(rootFolderPath, fallbackUUID);
            return Ok(new { jobId = jobId.ToString() });
        }
        catch (UnmatchedScanFallbackUUIDConflictException)
        {
            return Conflict(new
            {
                message = "This fallback UUID is already used for another root folder.",
                code = "unmatched_scan_job_id_conflict"
            });
        }
    }

    /// <summary>
    /// Returns the status and results of a previously enqueued unmatched scan job.
    /// </summary>
    [HttpGet("unmatched-results/{jobId}")]
    public IActionResult GetUnmatchedResults(Guid jobId)
    {
        if (!_unmatchedQueue.TryGetJob(jobId, out var found) || found == null)
            return NotFound(new { message = "Scan job not found" });

        var job = found.Snapshot();
        return Ok(new
        {
            jobId = job.Id.ToString(),
            status = job.Status,
            error = UnmatchedScanPublicError.FromInternal(job.Error),
            errorReason = job.Status == "Failed"
                ? job.ErrorReason ?? UnmatchedScanFailureReason.ScanFailed
                : null,
            enqueuedAt = job.EnqueuedAt,
            completedAt = job.CompletedAt,
            expiresInSeconds = ExpiresInSeconds(job.ExpiresAt),
            warnings = job.Warnings,
            items = job.Results ?? []
        });
    }

    /// <summary>
    /// Returns the status of an unmatched scan job, without its results: whether the server still
    /// has it (404 after a restart or once it expired). Found by the job's id, or by a fallback UUID
    /// of a start that led to it; the answer gives the job's id.
    /// </summary>
    [HttpGet("unmatched-jobs/{jobId}")]
    public IActionResult GetUnmatchedJob(Guid jobId)
    {
        if (!_unmatchedQueue.TryFindJob(jobId, out var found) || found == null)
            return NotFound(new { message = "Scan job not found" });

        var job = found.Snapshot();
        return Ok(new { jobId = job.Id.ToString(), status = job.Status, expiresInSeconds = ExpiresInSeconds(job.ExpiresAt) });
    }

    // Seconds before the server removes an ended job (null while it runs): a delay rather than a
    // date, so the browser's clock does not matter
    private static int? ExpiresInSeconds(DateTime? expiresAt) =>
        expiresAt is { } at
            ? (int)Math.Max(0, Math.Ceiling((at - DateTime.UtcNow).TotalSeconds))
            : null;

    /// <summary>
    /// Cancels a queued or running unmatched scan job, found by its id or a fallback UUID of a start
    /// that led to it (the answer gives the job's id). A queued job is skipped; a running one stops
    /// at its next checkpoint. A job that already finished keeps its status.
    /// </summary>
    [HttpPost("unmatched-jobs/{jobId}/cancel")]
    public IActionResult CancelUnmatchedScan(Guid jobId)
    {
        if (!_unmatchedQueue.TryCancel(jobId, out var job) || job == null)
            return NotFound(new { message = "Scan job not found" });

        var snapshot = job.Snapshot();
        return Ok(new { jobId = snapshot.Id.ToString(), status = snapshot.Status });
    }
}
