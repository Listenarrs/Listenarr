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
    // of its kind are set. Three announcers feed the hub (these changes, the stops, and the worker's
    // Completed and Failed), so events of different channels reach a page in no defined order: each
    // is a hint the page checks against the job's status, never a step in a sequence
    public sealed record UnmatchedScanJobChange(
        Guid JobExternalId,
        string Status,
        Guid? ReplacedBy = null,
        string? RootFolderPath = null,
        DateTime? StartedAt = null,
        UnmatchedScanBlocker? BlockedBy = null);
}
