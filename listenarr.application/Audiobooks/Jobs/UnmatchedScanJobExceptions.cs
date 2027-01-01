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

    // A fail of an active scan from a browser and tab that neither started it nor joined it
    public sealed class UnmatchedScanNotParticipantException(Guid jobExternalId)
        : InvalidOperationException($"The sender of the fail is not a participant of scan {jobExternalId}.")
    {
        public Guid JobExternalId { get; } = jobExternalId;
    }

    // A first send of a start whose id (or joined id) belongs to a scan that ended and is still held: the
    // browser reused an id for a new start. A resend of it is answered with how the scan ended instead
    public sealed class UnmatchedScanJobIdReusedException(Guid jobExternalId)
        : InvalidOperationException($"The job external id {jobExternalId} already led to a scan that ended: a new start needs a new id.")
    {
        public Guid JobExternalId { get; } = jobExternalId;
    }

    // A start whose job external id the server has a record of (it was canceled, failed, replaced or
    // expired): that outcome stands, so no job is made nor joined
    public sealed class UnmatchedScanJobEndedException(Guid jobExternalId, UnmatchedScanJobRecord record)
        : InvalidOperationException($"The job external id {jobExternalId} already ended: {record.Status}.")
    {
        public Guid JobExternalId { get; } = jobExternalId;
        public UnmatchedScanJobRecord Record { get; } = record;
    }
}
