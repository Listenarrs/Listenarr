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
namespace Listenarr.Application.Realtime.JobEvents
{
    // One event about a job, as queued: it has its id from that moment and keeps it through every retry
    // of its send. It travels as an envelope (see ToWireMessage): the fields every job type has, then the
    // type's own fields in Payload (status, counts... never the job's results). Origin is who started the job;
    // the event's last change is the one it makes itself, so LastChangeBy is its TriggeredBy
    public sealed record JobEvent(
        string JobType,
        string EventName,
        JobEventId EventId,
        Guid? JobExternalId,
        JobEventOrigin? TriggeredBy,
        IReadOnlyDictionary<string, object?> Payload,
        JobEventOrigin? Origin = null)
    {
        public JobEventOrigin? LastChangeBy => TriggeredBy;

        // { jobType, jobExternalId, eventId, triggeredBy, origin, lastChangeBy, payload }: every key is there,
        // an empty one as an explicit null. Live and replayed events are this same shape
        public IReadOnlyDictionary<string, object?> ToWireMessage() =>
            new Dictionary<string, object?>
            {
                ["jobType"] = JobType,
                ["jobExternalId"] = JobExternalId,
                ["eventId"] = EventId.ToString(),
                ["triggeredBy"] = TriggeredBy,
                ["origin"] = Origin,
                ["lastChangeBy"] = LastChangeBy,
                ["payload"] = Payload,
            };
    }
}
