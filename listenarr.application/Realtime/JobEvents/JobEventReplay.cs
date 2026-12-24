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
using System.Text.Json.Serialization;

namespace Listenarr.Application.Realtime.JobEvents
{
    // The events strictly between After and Until; no Until (the last range only) runs to the latest event
    public sealed record JobEventReplayRange(
        [property: JsonPropertyName("after")] string After,
        [property: JsonPropertyName("until"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Until);

    // Every event asked for, or none and the code of why: a partial answer would leave the tab a gap
    public sealed record JobEventReplayResult(IReadOnlyList<JobEvent> Events, string? ErrorCode)
    {
        public static JobEventReplayResult Refused(string errorCode) => new([], errorCode);
    }

    // Why a replay is refused: each makes the tab resync
    public static class JobEventReplayError
    {
        public const string ReplayLimitExceeded = "replay_limit_exceeded";
        public const string EventsUnavailable = "events_unavailable";
        public const string BootMismatch = "boot_mismatch";
        public const string InvalidRanges = "invalid_ranges";

        private const int BadRequestStatus = 400;
        private const int GoneStatus = 410;
        private const int UnprocessableStatus = 422;

        public static int StatusOf(string errorCode) => errorCode switch
        {
            ReplayLimitExceeded => UnprocessableStatus,
            EventsUnavailable or BootMismatch => GoneStatus,
            _ => BadRequestStatus,
        };
    }
}
