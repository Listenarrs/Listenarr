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
    // How a start went, as the page is told
    public static class UnmatchedScanStartOutcome
    {
        // Its own job, and no other job is active: it runs next
        public const string Started = "started";
        // Its own job, with another active job ahead of it (any folder)
        public const string Queued = "queued";
        // A queued or running scan of the same folder, under another id, which the start joined
        public const string Joined = "joined";
    }

    // The active job that keeps a start from running now
    public sealed record UnmatchedScanBlocker(string RootFolderPath, DateTime StartedAt);

    // JobExternalId: the job the start runs as, its own or the one it joined (the page follows that one)
    public sealed record UnmatchedScanStartResult(
        Guid JobExternalId,
        string Outcome,
        UnmatchedScanBlocker? BlockedBy);
}
