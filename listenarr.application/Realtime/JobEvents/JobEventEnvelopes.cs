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
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Listenarr.Application.Realtime.JobEvents
{
    // POST /api/v1/job-events/commands: the browser's ids, the job type, the command and its payload. Resend is
    // false on the first send of a command and true when the tab's service sends it again after no answer: it
    // lets the server tell a lost first send from a lost answer. Left out, it is a first send; an explicit null is
    // a wrong value (see ResendGiven)
    public sealed record JobCommandEnvelope(
        [property: JsonPropertyName("browserId")] string? BrowserId,
        [property: JsonPropertyName("sessionId")] string? SessionId,
        [property: JsonPropertyName("jobType")] string? JobType,
        [property: JsonPropertyName("command")] string? Command,
        [property: JsonPropertyName("payload")] JsonElement? Payload)
    {
        private bool? _resend;

        [JsonPropertyName("resend")]
        public bool? Resend
        {
            get => _resend;
            init
            {
                _resend = value;
                ResendGiven = true;
            }
        }

        // The deserializer calls the setter only for a field the body has, so a null Resend that was given (a wrong
        // value) is told from one left out (a first send)
        [JsonIgnore]
        public bool ResendGiven { get; private init; }
    }

    // POST /api/v1/job-events/queries: queries carry neither id
    public sealed record JobQueryEnvelope(
        [property: JsonPropertyName("jobType")] string? JobType,
        [property: JsonPropertyName("query")] string? Query,
        [property: JsonPropertyName("payload")] JsonElement? Payload);

    // The service's own queries, answered for every job type
    public static class JobEventQueryNames
    {
        public const string Replay = "replay";
        public const string Latest = "latest";
    }

    // replay: the events strictly between each range's After and Until (the last range may have no Until)
    public sealed record JobEventReplayQuery(
        [property: JsonPropertyName("ranges")] IReadOnlyList<JobEventReplayRange> Ranges);

    // The events, as they were sent, in event id order
    public sealed record JobEventReplayAnswer(
        [property: JsonPropertyName("events")] IReadOnlyList<IReadOnlyDictionary<string, object?>> Events);

    // latest: nothing to ask
    public sealed record JobEventLatestQuery;

    // Each job type's last queued event, with the boot and the one limit the tabs share (for the periodic check)
    public sealed record JobEventLatestAnswer(
        [property: JsonPropertyName("bootTimestamp")] long BootTimestamp,
        [property: JsonPropertyName("eventReplayLimit")] int EventReplayLimit,
        [property: JsonPropertyName("latestEventIds"), JsonIgnore(Condition = JsonIgnoreCondition.Never)] IReadOnlyDictionary<string, string?> LatestEventIds);

    // The one entry point for jobs over HTTP
    public interface IJobEventDispatcher
    {
        Task<JobHandlerResult> ExecuteCommandAsync(JobCommandEnvelope envelope, CancellationToken cancellationToken);

        Task<JobHandlerResult> ExecuteQueryAsync(JobQueryEnvelope envelope, CancellationToken cancellationToken);
    }
}
