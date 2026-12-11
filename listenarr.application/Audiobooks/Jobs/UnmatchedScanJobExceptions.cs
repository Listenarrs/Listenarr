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
    // A job external id already used for another root folder
    public sealed class UnmatchedScanJobExternalIdConflictException(Guid jobExternalId)
        : InvalidOperationException($"The job external id {jobExternalId} is already used for another folder.")
    {
        public Guid JobExternalId { get; } = jobExternalId;
    }

    // A start whose job external id was canceled before the job existed: the user's cancel stands
    public sealed class UnmatchedScanJobCanceledException(Guid jobExternalId)
        : InvalidOperationException($"The job external id {jobExternalId} was canceled before its scan started.")
    {
        public Guid JobExternalId { get; } = jobExternalId;
    }
}
