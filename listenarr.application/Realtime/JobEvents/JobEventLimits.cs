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
    // The named limits of the job event service. Defaults are the production values; a test passes
    // smaller ones
    public sealed record JobEventLimits
    {
        // Pending events of one type before the type overflows: far more than a scan makes in the time a
        // send takes, so only a hub that is stuck reaches it
        public const int DefaultPendingPerType = 1000;
        // The events of each type kept for the replay query
        public const int DefaultReplayBufferSize = 500;
        // The one limit for the server and the tabs: more events than this are fetched by a resync
        public const int DefaultEventReplayLimit = 300;
        // The ranges a replay query may hold (one per gap a tab saw)
        public const int DefaultMaxReplayRanges = 20;
        public const int DefaultSendAttempts = 3;
        public static readonly TimeSpan DefaultSendRetryDelay = TimeSpan.FromMilliseconds(500);
        // One send of one event: a hub connection that never answers counts as a failed attempt. The one sender takes
        // the events in order, so a stuck event still holds the events of every type behind it for its whole retry
        // series (SendAttempts timeouts and the delays between them, about 31 s by default); the timeout only ends it
        public static readonly TimeSpan DefaultSendTimeout = TimeSpan.FromSeconds(10);

        public int PendingPerType { get; init; } = DefaultPendingPerType;
        public int ReplayBufferSize { get; init; } = DefaultReplayBufferSize;
        public int EventReplayLimit { get; init; } = DefaultEventReplayLimit;
        public int MaxReplayRanges { get; init; } = DefaultMaxReplayRanges;
        public int SendAttempts { get; init; } = DefaultSendAttempts;
        public TimeSpan SendRetryDelay { get; init; } = DefaultSendRetryDelay;
        public TimeSpan SendTimeout { get; init; } = DefaultSendTimeout;
    }
}
