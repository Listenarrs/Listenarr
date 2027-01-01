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
    // A job the server holds, as the list of held jobs tells it (no results, no server Id)
    public sealed record UnmatchedScanJobListing(
        Guid JobExternalId,
        string RootFolderPath,
        string Status,
        DateTime EnqueuedAt,
        DateTime? CompletedAt,
        DateTime? ExpiresAt,
        int? ItemCount,
        string? ErrorReason,
        UnmatchedScanBlocker? BlockedBy,
        UnmatchedScanActors Actors,
        JobEventId? LatestEventId);
}
