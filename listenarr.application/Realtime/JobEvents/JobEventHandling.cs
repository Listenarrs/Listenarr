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
    // The codes the job event service answers with (a handler adds its own: root_folder_not_found...)
    public static class JobEventErrorCodes
    {
        public const string UnknownJobType = "unknown_job_type";
        public const string UnknownCommand = "unknown_command";
        public const string UnknownQuery = "unknown_query";
        public const string InvalidPayload = "invalid_payload";
        public const string OriginRequired = "origin_required";
        public const string JobIdConflict = "job_id_conflict";
        public const string JobNotFound = "job_not_found";
        // A fail of an active scan from a browser and tab that neither started it nor joined it
        public const string NotAParticipant = "not_a_participant";
    }

    public sealed record JobFieldError(
        [property: JsonPropertyName("field")] string Field,
        [property: JsonPropertyName("message")] string Message);

    // The body of every refusal: a code the page branches on, a message for a person, the fields of an
    // invalid payload, and what else the code needs to say (a 409's job, for example)
    public sealed record JobEventError(
        [property: JsonPropertyName("code")] string Code,
        [property: JsonPropertyName("message")] string Message,
        [property: JsonPropertyName("fieldErrors"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<JobFieldError>? FieldErrors = null,
        [property: JsonPropertyName("details"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyDictionary<string, object?>? Details = null);

    // What a handler answers: the HTTP status and the body (the typed response of its command or query, or a
    // JobEventError)
    public sealed record JobHandlerResult(int Status, object Body)
    {
        private const int OkStatus = 200;
        private const int BadRequestStatus = 400;

        public bool IsSuccess => Status is >= 200 and < 300;

        public static JobHandlerResult Ok(object body) => new(OkStatus, body);

        public static JobHandlerResult Error(
            int status,
            string code,
            string message,
            IReadOnlyDictionary<string, object?>? details = null) =>
            new(status, new JobEventError(code, message, null, details));

        public static JobHandlerResult InvalidPayload(params JobFieldError[] fieldErrors) =>
            new(BadRequestStatus, new JobEventError(
                JobEventErrorCodes.InvalidPayload,
                "The payload does not match the command or query.",
                fieldErrors));
    }

    // Who sent the command (the two ids every command carries), and whether it is the tab's resend of a
    // command it got no answer for. Only a start acts on Resend; the other commands only log it
    public sealed record JobCommandContext(JobEventOrigin Origin, bool Resend = false);

    // One command of a job type: its name, its typed request and response, and what it does. The service binds
    // the payload to RequestType before calling it, and the API description lists both types
    public sealed class JobCommandDescriptor
    {
        private JobCommandDescriptor(
            string name,
            Type requestType,
            Type responseType,
            Func<JobCommandContext, object, CancellationToken, Task<JobHandlerResult>> handle)
        {
            Name = name;
            RequestType = requestType;
            ResponseType = responseType;
            Handle = handle;
        }

        public string Name { get; }
        public Type RequestType { get; }
        public Type ResponseType { get; }
        public Func<JobCommandContext, object, CancellationToken, Task<JobHandlerResult>> Handle { get; }

        public static JobCommandDescriptor Create<TRequest, TResponse>(
            string name,
            Func<JobCommandContext, TRequest, CancellationToken, Task<JobHandlerResult>> handle)
            where TRequest : class =>
            new(name, typeof(TRequest), typeof(TResponse), (context, request, cancellationToken) =>
                handle(context, (TRequest)request, cancellationToken));
    }

    public sealed class JobQueryDescriptor
    {
        private JobQueryDescriptor(
            string name,
            Type requestType,
            Type responseType,
            Func<object, CancellationToken, Task<JobHandlerResult>> handle)
        {
            Name = name;
            RequestType = requestType;
            ResponseType = responseType;
            Handle = handle;
        }

        public string Name { get; }
        public Type RequestType { get; }
        public Type ResponseType { get; }
        public Func<object, CancellationToken, Task<JobHandlerResult>> Handle { get; }

        public static JobQueryDescriptor Create<TRequest, TResponse>(
            string name,
            Func<TRequest, CancellationToken, Task<JobHandlerResult>> handle)
            where TRequest : class =>
            new(name, typeof(TRequest), typeof(TResponse), (request, cancellationToken) =>
                handle((TRequest)request, cancellationToken));
    }

    // What a job type registers with the job event service: its type name, its commands and its queries. The
    // service finds the handler by JobType and answers what the handler answers, as is
    public interface IJobEventHandler
    {
        string JobType { get; }

        IReadOnlyList<JobCommandDescriptor> Commands { get; }

        IReadOnlyList<JobQueryDescriptor> Queries { get; }
    }
}
