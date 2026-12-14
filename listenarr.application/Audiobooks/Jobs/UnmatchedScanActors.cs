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
    // Who acted on a scan, as every answer and event about it tells: Origin started it, JoinedBy are the
    // starts that joined it, AcknowledgedBy answered "Queue my scan", LastChangeBy is the triggeredBy of its
    // latest event (null for a change the server made by itself). Two random ids each, never personal data
    public sealed record UnmatchedScanActors(
        JobEventOrigin? Origin,
        IReadOnlyList<JobEventOrigin> JoinedBy,
        JobEventOrigin? AcknowledgedBy,
        JobEventOrigin? LastChangeBy)
    {
        public static readonly UnmatchedScanActors None = new(null, [], null, null);

        // By value, joinedBy included: two reads of the same scan are equal (a list compares by reference)
        public bool Equals(UnmatchedScanActors? other) =>
            other != null
            && Origin == other.Origin
            && AcknowledgedBy == other.AcknowledgedBy
            && LastChangeBy == other.LastChangeBy
            && JoinedBy.SequenceEqual(other.JoinedBy);

        public override int GetHashCode() => HashCode.Combine(Origin, AcknowledgedBy, LastChangeBy, JoinedBy.Count);

        // The keys the events carry them under (the same names the answers use)
        public void AddTo(IDictionary<string, object?> payload)
        {
            payload["origin"] = Origin;
            payload["joinedBy"] = JoinedBy;
            payload["acknowledgedBy"] = AcknowledgedBy;
            payload["lastChangeBy"] = LastChangeBy;
        }
    }

    // What an acknowledgement ("Queue my scan") did
    public enum UnmatchedScanAcknowledgement
    {
        // Nothing is known of the id: no job, no record
        UnknownJob,
        // First answer: recorded, and an event told the tabs
        Recorded,
        // Answered before (by any browser or tab): nothing changes, no event
        AlreadyRecorded,
        // The scan already ended: there is no waiting scan left to settle, nothing changes
        NotWaiting,
    }
}
