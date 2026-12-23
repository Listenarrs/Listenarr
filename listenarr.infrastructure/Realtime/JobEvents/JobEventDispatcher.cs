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

namespace Listenarr.Infrastructure.Realtime.JobEvents
{
    // The single entry point for jobs over HTTP. A command or query goes to the handler of its job type, with
    // its payload checked against the handler's typed request; the handler's answer is returned as it is. The
    // service itself answers the replay and latest queries for every job type
    public sealed class JobEventDispatcher(IEnumerable<IJobEventHandler> handlers, JobEventQueue events) : IJobEventDispatcher
    {
        private const int BadRequestStatus = 400;
        private const int OkStatus = 200;
        private const string BrowserIdField = "browserId";
        private const string SessionIdField = "sessionId";
        private const string ResendField = "resend";
        // Only the form with hyphens: braces or none would be other spellings of the same id
        private const string UuidFormat = "D";
        private readonly IReadOnlyList<IJobEventHandler> _handlers = handlers.ToList();

        public async Task<JobHandlerResult> ExecuteCommandAsync(JobCommandEnvelope envelope, CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(envelope.BrowserId) || string.IsNullOrWhiteSpace(envelope.SessionId))
                return Refuse(JobEventErrorCodes.OriginRequired, "A command carries the browserId and the sessionId of its sender.");
            // Stored in every job and event and sent to every tab, so their size is bounded: the page makes them UUIDs
            var notUuids = new List<JobFieldError>();
            if (!TryCanonicalUuid(envelope.BrowserId, out var browserId)) notUuids.Add(new JobFieldError(BrowserIdField, "Must be a UUID."));
            if (!TryCanonicalUuid(envelope.SessionId, out var sessionId)) notUuids.Add(new JobFieldError(SessionIdField, "Must be a UUID."));
            if (notUuids.Count > 0) return JobHandlerResult.InvalidPayload([.. notUuids]);
            if (envelope is { ResendGiven: true, Resend: null })
                return JobHandlerResult.InvalidPayload([new JobFieldError(ResendField, "Must be true or false.")]);
            var handler = HandlerOf(envelope.JobType);
            if (handler == null) return Refuse(JobEventErrorCodes.UnknownJobType, $"The job type '{envelope.JobType}' is not known.");
            var command = handler.Commands.FirstOrDefault(candidate => candidate.Name == envelope.Command);
            if (command == null) return Refuse(JobEventErrorCodes.UnknownCommand, $"The command '{envelope.Command}' is not known for {handler.JobType}.");
            if (!JobPayloadBinder.TryBind(command.RequestType, envelope.Payload, out var request, out var fieldErrors))
                return JobHandlerResult.InvalidPayload([.. fieldErrors]);
            return await command.Handle(
                new JobCommandContext(new JobEventOrigin(browserId, sessionId), envelope.Resend is true),
                request!,
                cancellationToken);
        }

        public async Task<JobHandlerResult> ExecuteQueryAsync(JobQueryEnvelope envelope, CancellationToken cancellationToken)
        {
            var handler = HandlerOf(envelope.JobType);
            if (handler == null) return Refuse(JobEventErrorCodes.UnknownJobType, $"The job type '{envelope.JobType}' is not known.");
            if (envelope.Query is JobEventQueryNames.Replay or JobEventQueryNames.Latest)
                return AnswerService(handler.JobType, envelope);
            var query = handler.Queries.FirstOrDefault(candidate => candidate.Name == envelope.Query);
            if (query == null) return Refuse(JobEventErrorCodes.UnknownQuery, $"The query '{envelope.Query}' is not known for {handler.JobType}.");
            if (!JobPayloadBinder.TryBind(query.RequestType, envelope.Payload, out var request, out var fieldErrors))
                return JobHandlerResult.InvalidPayload([.. fieldErrors]);
            return await query.Handle(request!, cancellationToken);
        }

        // Parsed, not just checked: TryParseExact lets white space around the 36 characters through, so the id that is
        // stored, compared and sent to every tab is the parsed one, lower case without padding. The same browser in any
        // spelling is then one origin (and one participant, one joiner)
        private static bool TryCanonicalUuid(string? uuid, out string canonical)
        {
            var parsed = Guid.TryParseExact(uuid, UuidFormat, out var guid);
            canonical = guid.ToString(UuidFormat);
            return parsed;
        }

        private IJobEventHandler? HandlerOf(string? jobType) =>
            _handlers.FirstOrDefault(candidate => candidate.JobType == jobType);

        private JobHandlerResult AnswerService(string jobType, JobQueryEnvelope envelope)
        {
            if (envelope.Query == JobEventQueryNames.Latest)
            {
                if (!JobPayloadBinder.TryBind(typeof(JobEventLatestQuery), envelope.Payload, out _, out var latestErrors))
                    return JobHandlerResult.InvalidPayload([.. latestErrors]);
                return JobHandlerResult.Ok(new JobEventLatestAnswer(
                    events.BootTimestamp,
                    events.EventReplayLimit,
                    _handlers.ToDictionary(handler => handler.JobType, handler => events.LatestEventId(handler.JobType)?.ToString())));
            }

            if (!JobPayloadBinder.TryBind(typeof(JobEventReplayQuery), envelope.Payload, out var request, out var fieldErrors))
                return JobHandlerResult.InvalidPayload([.. fieldErrors]);
            var replayed = events.Replay(jobType, ((JobEventReplayQuery)request!).Ranges);
            return replayed.ErrorCode is { } code
                ? new JobHandlerResult(JobEventReplayError.StatusOf(code), new JobEventError(code, "The events cannot be replayed: resync."))
                : new JobHandlerResult(OkStatus, new JobEventReplayAnswer(replayed.Events.Select(jobEvent => jobEvent.ToWireMessage()).ToList()));
        }

        private static JobHandlerResult Refuse(string code, string message) =>
            JobHandlerResult.Error(BadRequestStatus, code, message);
    }
}
