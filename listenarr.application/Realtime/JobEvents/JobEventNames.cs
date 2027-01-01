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
    // The job types the event service knows
    public static class JobEventTypes
    {
        public const string UnmatchedScan = "UnmatchedScan";
    }

    // The SignalR event names of the job events the service itself makes
    public static class JobEventNames
    {
        // The server dropped events of a type: a tab receiving it resyncs that type
        public const string Overflow = "JobEventsOverflow";
    }
}
