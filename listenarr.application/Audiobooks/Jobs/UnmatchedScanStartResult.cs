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
    // How a start went, as the page is told
    public static class UnmatchedScanStartOutcome
    {
        // Its own job, and no other job is queued or processing: it runs next. A job stopped while its
        // scan can't be interrupted (a directory listing) is no longer active but still holds the worker,
        // so a start may be answered started and wait until that scan returns
        public const string Started = "started";
        // Its own job, with another active job ahead of it (any folder)
        public const string Queued = "queued";
        // A queued or running scan of the same folder, under another id, which the start joined
        public const string Joined = "joined";
    }

    // The active job that keeps a start from running now
    // Status: the blocker's status when it was read (Queued, Processing, or Canceled or Failed for a scan the worker
    // is still inside), so a page can tell a scan that already ended from one that runs
    public sealed record UnmatchedScanBlocker(string RootFolderPath, DateTime StartedAt, string Status);

    // JobExternalId: the job the start runs as, its own or the one it joined (the page follows that one).
    // Actors and LatestEventId are that job's, read in the same step as the start
    public sealed record UnmatchedScanStartResult(
        Guid JobExternalId,
        string Outcome,
        UnmatchedScanBlocker? BlockedBy,
        UnmatchedScanActors? Actors = null,
        JobEventId? LatestEventId = null);
}
