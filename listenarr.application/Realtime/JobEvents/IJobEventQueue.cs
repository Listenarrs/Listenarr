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
    // What the code that changes a job sees of the event service: producers only enqueue
    public interface IJobEventQueue
    {
        // The server process's start time (UTC, ms), fixed for its life: the first part of every event id
        long BootTimestamp { get; }

        // The one limit for the server and the tabs (see JobEventLimits)
        int EventReplayLimit { get; }

        // Gives the event its id and queues it, never waiting on a send. Called at the point where the job
        // changes, under the job's gate, so the ids follow the order of the changes. A full queue drops the
        // type's pending events and queues a JobEventsOverflow instead (see JobEventQueue)
        JobEvent Enqueue(
            string jobType,
            string eventName,
            Guid? jobExternalId,
            JobEventOrigin? triggeredBy,
            IReadOnlyDictionary<string, object?> payload,
            JobEventOrigin? origin = null);

        // The last event queued for the type, whatever job it was about; null while it has none since the boot
        JobEventId? LatestEventId(string jobType);
    }

    // Told once an event reached SignalR, so a job type can record it as the job's latest event id. Not
    // told of an event dropped after its retries
    public interface IJobEventSentObserver
    {
        string JobType { get; }

        void OnSent(JobEvent jobEvent);
    }
}
