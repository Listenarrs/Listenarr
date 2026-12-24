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
namespace Listenarr.Application.Audiobooks.Jobs
{
    // A change of a job the pages can't see coming, handed over as the queue makes it. Four kinds:
    // Queued (a job was made: its folder, its start time, and what it waits behind if anything),
    // Processing (the worker took it: the same folder and start time, so a page that missed Queued can
    // still show it), Replaced (a new scan of its folder; ReplacedBy names it) and Expired (retention or
    // cap). Not made for a join or a resend (no new job), nor for a Failed or Canceled job the purge
    // drops: its end was announced when it happened, and its record keeps that state. Only the fields
    // of its kind are set. Queued as a job event at the point where the queue makes the change, so the
    // events carry consecutive ids in the order of the changes
    public sealed record UnmatchedScanJobChange(
        Guid JobExternalId,
        string Status,
        Guid? ReplacedBy = null,
        string? RootFolderPath = null,
        DateTime? StartedAt = null,
        UnmatchedScanBlocker? BlockedBy = null,
        UnmatchedScanEnd? End = null);

    // How a scan ended (completed, failed or canceled), kept when a Replaced or Expired drop takes its
    // state: a page that never saw the end shows it from here. Counts only for a completed scan, the
    // reason only for a failed one; the others are explicit nulls
    public sealed record UnmatchedScanEnd(
        [property: System.Text.Json.Serialization.JsonPropertyName("status")] string Status,
        [property: System.Text.Json.Serialization.JsonPropertyName("completedAt")] DateTime? CompletedAt,
        [property: System.Text.Json.Serialization.JsonPropertyName("count")] int? Count,
        [property: System.Text.Json.Serialization.JsonPropertyName("warningCount")] int? WarningCount,
        [property: System.Text.Json.Serialization.JsonPropertyName("errorReason")] string? ErrorReason,
        [property: System.Text.Json.Serialization.JsonPropertyName("lastChangeBy")] Listenarr.Application.Realtime.JobEvents.JobEventOrigin? LastChangeBy = null);
}
