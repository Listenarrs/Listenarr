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
    // of its send. Payload holds what the event tells (status, counts...), never the job's results
    public sealed record JobEvent(
        string JobType,
        string EventName,
        JobEventId EventId,
        Guid? JobExternalId,
        JobEventOrigin? TriggeredBy,
        IReadOnlyDictionary<string, object?> Payload)
    {
        // The reserved keys are set last, so a payload can never replace one
        public IReadOnlyDictionary<string, object?> ToWireMessage()
        {
            var message = new Dictionary<string, object?>(Payload)
            {
                ["jobType"] = JobType,
                ["eventId"] = EventId.ToString(),
                ["triggeredBy"] = TriggeredBy,
            };
            if (JobExternalId is { } jobExternalId) message["jobExternalId"] = jobExternalId;
            return message;
        }
    }
}
