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
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Api.Features.JobEvents;

/// <summary>
/// The one entry point for jobs over HTTP: commands and queries go to the handler of their job type, which
/// declares its own typed requests and responses (the API description lists them under the `x-job-events`
/// extension of the document, with their schemas). Events come back over SignalR, not from here.
/// </summary>
[ApiController]
[Route("api/v{version:apiVersion}/job-events")]
[Tags("Job Events")]
public sealed class JobEventsController(IJobEventDispatcher dispatcher) : ControllerBase
{
    /// <summary>
    /// Runs a command of a job type: <c>{ browserId, sessionId, jobType, command, payload }</c>. The ids name who
    /// sends it (a command without them is refused with <c>origin_required</c>). Every command is idempotent by
    /// its job, so a repeat (a retry, another tab) answers the state without acting again. The answer is the
    /// command's typed response; a refusal is a <see cref="JobEventError"/> with a code. The ids must be UUIDs
    /// (400 invalid_payload naming the field). A <c>resend</c> flag tells the tab's first send from its resend: left
    /// out it is a first send, and a null is refused as invalid_payload. A field of the envelope itself with a wrong
    /// type (a number for <c>jobType</c>, say) is refused by the framework with its ProblemDetails 400, not by this
    /// service's error body.
    /// A <c>fail</c> of an active scan from a browser and tab that neither started it nor joined it is refused
    /// with 403 not_a_participant.
    /// </summary>
    [HttpPost("commands")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status400BadRequest)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status403Forbidden)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status404NotFound)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status409Conflict)]
    public async Task<IActionResult> RunCommand([FromBody] JobCommandEnvelope envelope, CancellationToken cancellationToken) =>
        Answer(await dispatcher.ExecuteCommandAsync(envelope, cancellationToken));

    /// <summary>
    /// Asks a query of a job type: <c>{ jobType, query, payload }</c> (no ids). The service itself answers
    /// <c>replay</c> (the events between ranges, in one answer, or a refusal: replay_limit_exceeded 422,
    /// events_unavailable 410, boot_mismatch 410, invalid_ranges 400) and <c>latest</c> (each job type's latest
    /// event id, with the boot and the replay limit).
    /// </summary>
    [HttpPost("queries")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status400BadRequest)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status404NotFound)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status410Gone)]
    [ProducesResponseType<JobEventError>(StatusCodes.Status422UnprocessableEntity)]
    public async Task<IActionResult> RunQuery([FromBody] JobQueryEnvelope envelope, CancellationToken cancellationToken) =>
        Answer(await dispatcher.ExecuteQueryAsync(envelope, cancellationToken));

    // The handler's status and body, as they are
    private ObjectResult Answer(JobHandlerResult answered) => StatusCode(answered.Status, answered.Body);
}
