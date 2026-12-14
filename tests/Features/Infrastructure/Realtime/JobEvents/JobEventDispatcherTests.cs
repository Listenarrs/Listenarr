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
using Listenarr.Tests.Common;
using System.Text.Json;
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Infrastructure.Realtime.JobEvents;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Infrastructure.Realtime.JobEvents;

// The single entry point: a command or a query goes to the handler of its job type with a payload checked
// against the handler's own typed request, and the handler's answer is returned as it is
[Trait("Name", "JobEventDispatcherTests")]
[Trait("Category", "Realtime")]
public sealed class JobEventDispatcherTests : BaseTests
{
    private const string EchoJobType = "EchoJob";
    private const string OtherJobType = "OtherJob";
    private const string EchoCommand = "echo";
    private const string EchoQuery = "peek";
    private const string StrictCommand = "strict";
    private static readonly Guid ScanId = Guid.Parse("11111111-2222-3333-4444-555555555555");

    [Fact]
    public async Task ExecuteCommandAsync_HandsTheTypedRequestAndTheOriginToTheHandlerOfItsJobType_AndReturnsItsAnswerAsIs()
    {
        var harness = new Harness();

        var answered = await harness.Dispatcher.ExecuteCommandAsync(
            Command(payload: Json(new { rootFolderId = 7, jobExternalId = ScanId, note = "hello" })),
            CancellationToken.None);

        Assert.Equal(201, answered.Status);
        Assert.Same(harness.Echo.Answer, answered);
        var call = Assert.Single(harness.Echo.Calls);
        Assert.Equal(new EchoRequest(7, ScanId, "hello"), call.Request);
        Assert.Equal(new JobEventOrigin("browser-1", "session-1"), call.Origin);
        Assert.Empty(harness.OtherHandler.Calls);
    }

    [Fact]
    public async Task ExecuteCommandAsync_AnOptionalFieldLeftOut_IsTheRequestsDefault()
    {
        var harness = new Harness();

        await harness.Dispatcher.ExecuteCommandAsync(
            Command(payload: Json(new { rootFolderId = 7, jobExternalId = ScanId })),
            CancellationToken.None);

        Assert.Equal(new EchoRequest(7, ScanId, null), harness.Echo.Calls.Single().Request);
    }

    [Theory]
    [InlineData(null, "session-1")]
    [InlineData("", "session-1")]
    [InlineData("  ", "session-1")]
    [InlineData("browser-1", null)]
    [InlineData("browser-1", "")]
    [InlineData(null, null)]
    public async Task ExecuteCommandAsync_AMissingBrowserIdOrSessionId_Is400OriginRequired_AndTheHandlerIsNotCalled(
        string? browserId,
        string? sessionId)
    {
        var harness = new Harness();

        var answered = await harness.Dispatcher.ExecuteCommandAsync(
            Command(browserId: browserId, sessionId: sessionId),
            CancellationToken.None);

        AssertError(answered, 400, JobEventErrorCodes.OriginRequired);
        Assert.Empty(harness.Echo.Calls);
    }

    [Fact]
    public async Task ExecuteCommandAsync_AnUnknownJobType_Is400UnknownJobType()
    {
        var answered = await new Harness().Dispatcher.ExecuteCommandAsync(
            Command(jobType: "NoSuchJob"),
            CancellationToken.None);

        AssertError(answered, 400, JobEventErrorCodes.UnknownJobType);
    }

    [Fact]
    public async Task ExecuteCommandAsync_AnUnknownCommand_Is400UnknownCommand_AndAQueryNameIsNotACommand()
    {
        var harness = new Harness();

        AssertError(
            await harness.Dispatcher.ExecuteCommandAsync(Command(command: "nope"), CancellationToken.None),
            400,
            JobEventErrorCodes.UnknownCommand);
        AssertError(
            await harness.Dispatcher.ExecuteCommandAsync(Command(command: EchoQuery), CancellationToken.None),
            400,
            JobEventErrorCodes.UnknownCommand);
        Assert.Empty(harness.Echo.Calls);
    }

    [Fact]
    public async Task ExecuteCommandAsync_AMissingRequiredField_Is400InvalidPayload_NamingTheField()
    {
        var harness = new Harness();

        var answered = await harness.Dispatcher.ExecuteCommandAsync(
            Command(payload: Json(new { rootFolderId = 7 })),
            CancellationToken.None);

        var error = AssertError(answered, 400, JobEventErrorCodes.InvalidPayload);
        Assert.Equal(["jobExternalId"], error.FieldErrors!.Select(fieldError => fieldError.Field));
        Assert.Empty(harness.Echo.Calls);
    }

    [Fact]
    public async Task ExecuteCommandAsync_SeveralBadFields_AreAllNamed()
    {
        var answered = await new Harness().Dispatcher.ExecuteCommandAsync(
            Command(payload: Json(new { stray = 1, other = true })),
            CancellationToken.None);

        var error = AssertError(answered, 400, JobEventErrorCodes.InvalidPayload);
        Assert.Equal(
            ["jobExternalId", "other", "rootFolderId", "stray"],
            error.FieldErrors!.Select(fieldError => fieldError.Field).Order());
    }

    [Theory]
    [InlineData("""{"rootFolderId":"seven","jobExternalId":"11111111-2222-3333-4444-555555555555"}""", "rootFolderId")]
    [InlineData("""{"rootFolderId":7,"jobExternalId":"not-a-guid"}""", "jobExternalId")]
    [InlineData("""{"rootFolderId":null,"jobExternalId":"11111111-2222-3333-4444-555555555555"}""", "rootFolderId")]
    public async Task ExecuteCommandAsync_AFieldOfTheWrongType_Is400InvalidPayload_NamingTheField(string payloadJson, string field)
    {
        var harness = new Harness();
        using var payload = JsonDocument.Parse(payloadJson);

        var answered = await harness.Dispatcher.ExecuteCommandAsync(
            new JobCommandEnvelope("browser-1", "session-1", EchoJobType, EchoCommand, payload.RootElement.Clone()),
            CancellationToken.None);

        var error = AssertError(answered, 400, JobEventErrorCodes.InvalidPayload);
        Assert.Contains(field, error.FieldErrors!.Select(fieldError => fieldError.Field));
        Assert.Empty(harness.Echo.Calls);
    }

    // A name that must be text is not null: the request is refused, never built with a null in it
    [Fact]
    public async Task ExecuteCommandAsync_ANullForAFieldThatCannotBeNull_Is400InvalidPayload_NamingTheField()
    {
        var harness = new Harness();

        var answered = await harness.Dispatcher.ExecuteCommandAsync(
            Command(command: StrictCommand, payload: Json(new { name = (string?)null })),
            CancellationToken.None);

        var error = AssertError(answered, 400, JobEventErrorCodes.InvalidPayload);
        Assert.Equal(["name"], error.FieldErrors!.Select(fieldError => fieldError.Field));
    }

    [Theory]
    [InlineData("[1,2]")]
    [InlineData("\"text\"")]
    [InlineData("12")]
    public async Task ExecuteCommandAsync_APayloadThatIsNotAnObject_Is400InvalidPayload(string payloadJson)
    {
        using var payload = JsonDocument.Parse(payloadJson);

        var answered = await new Harness().Dispatcher.ExecuteCommandAsync(
            new JobCommandEnvelope("browser-1", "session-1", EchoJobType, EchoCommand, payload.RootElement.Clone()),
            CancellationToken.None);

        var error = AssertError(answered, 400, JobEventErrorCodes.InvalidPayload);
        Assert.Equal(["payload"], error.FieldErrors!.Select(fieldError => fieldError.Field));
    }

    [Fact]
    public async Task ExecuteCommandAsync_NoPayloadAtAll_Is400InvalidPayload_ForARequestWithRequiredFields()
    {
        var answered = await new Harness().Dispatcher.ExecuteCommandAsync(Command(noPayload: true), CancellationToken.None);

        var error = AssertError(answered, 400, JobEventErrorCodes.InvalidPayload);
        Assert.Contains("rootFolderId", error.FieldErrors!.Select(fieldError => fieldError.Field));
    }

    [Fact]
    public async Task ExecuteQueryAsync_HandsTheTypedRequestToTheHandler_AndTakesNoOrigin_AndAnEmptyPayloadIsAnEmptyRequest()
    {
        var harness = new Harness();

        var answered = await harness.Dispatcher.ExecuteQueryAsync(
            new JobQueryEnvelope(EchoJobType, EchoQuery, null),
            CancellationToken.None);

        Assert.Equal(200, answered.Status);
        Assert.Same(harness.Echo.QueryAnswer, answered);
        Assert.Equal(new PeekRequest(), harness.Echo.QueryCalls.Single());
    }

    [Fact]
    public async Task ExecuteQueryAsync_UnknownJobTypeAndUnknownQuery_AreTheirOwn400s()
    {
        var harness = new Harness();

        AssertError(
            await harness.Dispatcher.ExecuteQueryAsync(new JobQueryEnvelope("NoSuchJob", EchoQuery, null), CancellationToken.None),
            400,
            JobEventErrorCodes.UnknownJobType);
        AssertError(
            await harness.Dispatcher.ExecuteQueryAsync(new JobQueryEnvelope(EchoJobType, "nope", null), CancellationToken.None),
            400,
            JobEventErrorCodes.UnknownQuery);
        AssertError(
            await harness.Dispatcher.ExecuteQueryAsync(new JobQueryEnvelope(EchoJobType, EchoCommand, null), CancellationToken.None),
            400,
            JobEventErrorCodes.UnknownQuery);
    }

    [Fact]
    public async Task ExecuteQueryAsync_Replay_ReturnsTheEventsInOneAnswer_ForAnyRegisteredJobType()
    {
        var harness = new Harness();
        var events = Enumerable.Range(0, 4)
            .Select(_ => harness.Events.Enqueue(EchoJobType, "EchoChanged", ScanId, null, new Dictionary<string, object?> { ["status"] = "Queued" }))
            .ToList();

        var answered = await harness.Dispatcher.ExecuteQueryAsync(
            new JobQueryEnvelope(
                EchoJobType,
                JobEventQueryNames.Replay,
                Json(new { ranges = new[] { new { after = events[0].EventId.ToString(), until = (string?)null } } })),
            CancellationToken.None);

        Assert.Equal(200, answered.Status);
        var answer = Assert.IsType<JobEventReplayAnswer>(answered.Body);
        Assert.Equal(
            events.Skip(1).Select(queued => queued.EventId.ToString()),
            answer.Events.Select(replayed => (string)replayed["eventId"]!));
        // The same envelopes as the live events: the type's own fields stay in the payload
        Assert.All(answer.Events, replayed =>
        {
            Assert.Equal(EchoJobType, replayed["jobType"]);
            Assert.Equal(ScanId, replayed["jobExternalId"]);
            Assert.Equal("Queued", Assert.IsAssignableFrom<IReadOnlyDictionary<string, object?>>(replayed["payload"])["status"]);
            Assert.False(replayed.ContainsKey("status"));
        });
    }

    [Theory]
    [InlineData(JobEventReplayError.EventsUnavailable, 410)]
    [InlineData(JobEventReplayError.InvalidRanges, 400)]
    public async Task ExecuteQueryAsync_ARefusedReplay_AnswersItsCodeAndStatus_AndNoEvent(string code, int status)
    {
        var harness = new Harness(pendingPerType: 2);
        Func<Task<JobHandlerResult>> refused = code == JobEventReplayError.InvalidRanges
            ? () => harness.ReplayAsync(new { ranges = new[] { new { after = "garbage", until = (string?)null } } })
            : () => harness.ReplayLostEventAsync();

        var answered = await refused();

        AssertError(answered, status, code);
    }

    [Fact]
    public async Task ExecuteQueryAsync_Latest_AnswersEachTypesLatestEventId_WithTheBootAndTheLimit()
    {
        var harness = new Harness();
        var last = harness.Events.Enqueue(EchoJobType, "EchoChanged", ScanId, null, new Dictionary<string, object?>());

        var answered = await harness.Dispatcher.ExecuteQueryAsync(
            new JobQueryEnvelope(EchoJobType, JobEventQueryNames.Latest, null),
            CancellationToken.None);

        var answer = Assert.IsType<JobEventLatestAnswer>(answered.Body);
        Assert.Equal(harness.Events.BootTimestamp, answer.BootTimestamp);
        Assert.Equal(harness.Limits.EventReplayLimit, answer.EventReplayLimit);
        Assert.Equal(last.EventId.ToString(), answer.LatestEventIds[EchoJobType]);
        // A type with no event since the boot is null, not missing
        Assert.True(answer.LatestEventIds.ContainsKey(OtherJobType));
        Assert.Null(answer.LatestEventIds[OtherJobType]);
    }

    private static JobCommandEnvelope Command(
        string? browserId = "browser-1",
        string? sessionId = "session-1",
        string? jobType = EchoJobType,
        string? command = EchoCommand,
        JsonElement? payload = null,
        bool noPayload = false) =>
        new(
            browserId,
            sessionId,
            jobType,
            command,
            noPayload ? null : payload ?? Json(new { rootFolderId = 7, jobExternalId = ScanId }));

    private static JsonElement Json(object value) => JsonSerializer.SerializeToElement(value);

    private static JobEventError AssertError(JobHandlerResult answered, int status, string code)
    {
        Assert.Equal(status, answered.Status);
        var error = Assert.IsType<JobEventError>(answered.Body);
        Assert.Equal(code, error.Code);
        return error;
    }

    private sealed record EchoRequest(int RootFolderId, Guid JobExternalId, string? Note = null);

    private sealed record EchoAnswer(string Said);

    private sealed record StrictRequest(string Name);

    private sealed record PeekRequest;

    private sealed record PeekAnswer(int Seen);

    private sealed class EchoHandler(string jobType) : IJobEventHandler
    {
        public sealed record CommandCall(EchoRequest Request, JobEventOrigin Origin);

        public List<CommandCall> Calls { get; } = [];
        public List<PeekRequest> QueryCalls { get; } = [];
        public JobHandlerResult Answer { get; } = new(201, new EchoAnswer("echoed"));
        public JobHandlerResult QueryAnswer { get; } = JobHandlerResult.Ok(new PeekAnswer(1));

        public string JobType => jobType;

        public IReadOnlyList<JobCommandDescriptor> Commands =>
        [
            JobCommandDescriptor.Create<EchoRequest, EchoAnswer>(EchoCommand, (context, request, _) =>
            {
                Calls.Add(new CommandCall(request, context.Origin));
                return Task.FromResult(Answer);
            }),
            JobCommandDescriptor.Create<StrictRequest, EchoAnswer>(StrictCommand, (_, _, _) => Task.FromResult(Answer)),
        ];

        public IReadOnlyList<JobQueryDescriptor> Queries =>
        [
            JobQueryDescriptor.Create<PeekRequest, PeekAnswer>(EchoQuery, (request, _) =>
            {
                QueryCalls.Add(request);
                return Task.FromResult(QueryAnswer);
            }),
        ];
    }

    private sealed class Harness
    {
        public Harness(int pendingPerType = 100)
        {
            Limits = new JobEventLimits { EventReplayLimit = 3, PendingPerType = pendingPerType };
            Events = new JobEventQueue(NullLogger<JobEventQueue>.Instance, Limits);
            Echo = new EchoHandler(EchoJobType);
            OtherHandler = new EchoHandler(OtherJobType);
            Dispatcher = new JobEventDispatcher([Echo, OtherHandler], Events);
        }

        public JobEventLimits Limits { get; }
        public JobEventQueue Events { get; }
        public EchoHandler Echo { get; }
        public EchoHandler OtherHandler { get; }
        public JobEventDispatcher Dispatcher { get; }

        public Task<JobHandlerResult> ReplayAsync(object payload) =>
            Dispatcher.ExecuteQueryAsync(
                new JobQueryEnvelope(EchoJobType, JobEventQueryNames.Replay, Json(payload)),
                CancellationToken.None);

        // Three queued events overflow the type's two pending slots: the ones dropped are lost for replay
        public Task<JobHandlerResult> ReplayLostEventAsync()
        {
            var queued = Enumerable.Range(0, 3)
                .Select(_ => Events.Enqueue(EchoJobType, "EchoChanged", ScanId, null, new Dictionary<string, object?>()))
                .ToList();
            return ReplayAsync(new { ranges = new[] { new { after = queued[0].EventId.ToString(), until = (string?)queued[2].EventId.ToString() } } });
        }
    }
}
