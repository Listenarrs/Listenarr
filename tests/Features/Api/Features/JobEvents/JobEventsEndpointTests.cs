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
using System.Net;
using System.Text;
using System.Text.Json;
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Infrastructure.Realtime.JobEvents;
using Listenarr.Tests.Common;
using Microsoft.OpenApi;
using Swashbuckle.AspNetCore.Swagger;

namespace Listenarr.Tests.Features.Api.Features.JobEvents;

// The two endpoints in the real application: the composition wires the event queue to the scan queue, the commands
// and queries reach the unmatched-scan handler, and the API description lists its typed classes
[Trait("Name", "JobEventsEndpointTests")]
[Trait("Category", "Api")]
public sealed class JobEventsEndpointTests : BaseTests
{
    private const string CommandsPath = "/api/v1/job-events/commands";
    private const string QueriesPath = "/api/v1/job-events/queries";

    [Fact]
    public async Task TheScanQueueOfTheApplication_QueuesItsEventsInTheServicesEventQueue()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        var queue = factory.Services.GetRequiredService<IUnmatchedScanQueueService>();
        var events = factory.Services.GetRequiredService<JobEventQueue>();
        Assert.Null(events.LatestEventId(JobEventTypes.UnmatchedScan));

        await queue.EnqueueAsync(FileUtils.GetAbsolutePath("wired-root"), Guid.NewGuid());

        Assert.NotNull(events.LatestEventId(JobEventTypes.UnmatchedScan));
        // The same instance records what was sent
        Assert.Same(queue, factory.Services.GetRequiredService<IEnumerable<IJobEventSentObserver>>().Single());
    }

    [Fact]
    public async Task Commands_WithoutTheBrowserAndSessionIds_Are400OriginRequired()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        using var client = factory.CreateClient();

        using var response = await PostAsync(
            client,
            CommandsPath,
            """{"jobType":"UnmatchedScan","command":"cancel","payload":{"jobExternalId":"11111111-2222-3333-4444-555555555555"}}""");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(JobEventErrorCodes.OriginRequired, (await ReadAsync(response)).GetProperty("code").GetString());
    }

    [Fact]
    public async Task Commands_ACancelWithItsIds_AnswersTheTypedResponse_WithWhoActed()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        using var client = factory.CreateClient();
        var scan = Guid.NewGuid();

        using var response = await PostAsync(
            client,
            CommandsPath,
            $$$"""{"browserId":"6f1f6d2a-3c3e-4b8a-9d57-0a1b2c3d4e5f","sessionId":"0c4b8e1a-52d7-4f3b-8a69-1e2d3c4b5a69","jobType":"UnmatchedScan","command":"cancel","payload":{"jobExternalId":"{{{scan}}}"}}""");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var answer = await ReadAsync(response);
        Assert.Equal(scan.ToString(), answer.GetProperty("jobExternalId").GetString());
        Assert.Equal(UnmatchedScanStatus.Canceled, answer.GetProperty("status").GetString());
        // Present as null, not left out
        Assert.Equal(JsonValueKind.Null, answer.GetProperty("origin").ValueKind);
        Assert.Equal("6f1f6d2a-3c3e-4b8a-9d57-0a1b2c3d4e5f", answer.GetProperty("lastChangeBy").GetProperty("browserId").GetString());
    }

    [Fact]
    public async Task Commands_AnInvalidPayload_Is400WithTheFieldErrors()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        using var client = factory.CreateClient();

        using var response = await PostAsync(
            client,
            CommandsPath,
            """{"browserId":"6f1f6d2a-3c3e-4b8a-9d57-0a1b2c3d4e5f","sessionId":"0c4b8e1a-52d7-4f3b-8a69-1e2d3c4b5a69","jobType":"UnmatchedScan","command":"start","payload":{"rootFolderId":1}}""");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = await ReadAsync(response);
        Assert.Equal(JobEventErrorCodes.InvalidPayload, error.GetProperty("code").GetString());
        Assert.Equal("jobExternalId", error.GetProperty("fieldErrors")[0].GetProperty("field").GetString());
    }

    // A null the typed envelope can't hold is still the service's own refusal, naming the field, not the framework's
    [Fact]
    public async Task Commands_ANullResend_Is400InvalidPayload_NamingTheField()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        using var client = factory.CreateClient();

        using var response = await PostAsync(
            client,
            CommandsPath,
            """{"browserId":"6f1f6d2a-3c3e-4b8a-9d57-0a1b2c3d4e5f","sessionId":"0c4b8e1a-52d7-4f3b-8a69-1e2d3c4b5a69","jobType":"UnmatchedScan","command":"cancel","resend":null,"payload":{"jobExternalId":"11111111-2222-3333-4444-555555555555"}}""");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = await ReadAsync(response);
        Assert.Equal(JobEventErrorCodes.InvalidPayload, error.GetProperty("code").GetString());
        Assert.Equal("resend", error.GetProperty("fieldErrors")[0].GetProperty("field").GetString());
    }

    // A job-event handler registered twice for one job type (or one the binder can't serve) stops the host from starting
    [Fact]
    public void TheHost_WithTwoHandlersForOneJobType_FailsToStart_NamingTheType()
    {
        using var parent = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        using var factory = parent.WithWebHostBuilder(builder => builder.ConfigureServices(
            services => services.AddScoped<IJobEventHandler>(_ => new TwinHandler())));

        var failure = Assert.ThrowsAny<Exception>(() => factory.CreateClient());

        // The validator's own refusal, not any failure that happens to name the job type
        Assert.Contains(
            CausesOf(failure),
            cause => cause is InvalidOperationException
                && cause.Message == $"Two job event handlers are registered for the job type {JobEventTypes.UnmatchedScan}.");
    }

    // The host wraps what a hosted service throws at start: every exception in the chain
    private static IEnumerable<Exception> CausesOf(Exception failure)
    {
        for (var cause = failure; cause != null; cause = cause.InnerException)
        {
            yield return cause;
            if (cause is AggregateException aggregate)
                foreach (var inner in aggregate.InnerExceptions.SelectMany(CausesOf)) yield return inner;
        }
    }

    private sealed class TwinHandler : IJobEventHandler
    {
        public string JobType => JobEventTypes.UnmatchedScan;
        public IReadOnlyList<JobCommandDescriptor> Commands => [];
        public IReadOnlyList<JobQueryDescriptor> Queries => [];
    }

    [Fact]
    public async Task Queries_LatestAndList_AnswerTheBootTheLimitAndTheEventIds()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        using var client = factory.CreateClient();

        using var latest = await PostAsync(client, QueriesPath, """{"jobType":"UnmatchedScan","query":"latest"}""");
        using var list = await PostAsync(client, QueriesPath, """{"jobType":"UnmatchedScan","query":"list"}""");

        var latestAnswer = await ReadAsync(latest);
        Assert.True(latestAnswer.GetProperty("bootTimestamp").GetInt64() > 0);
        Assert.Equal(JobEventLimits.DefaultEventReplayLimit, latestAnswer.GetProperty("eventReplayLimit").GetInt32());
        Assert.Equal(JsonValueKind.Null, latestAnswer.GetProperty("latestEventIds").GetProperty("UnmatchedScan").ValueKind);
        var listAnswer = await ReadAsync(list);
        Assert.Equal(JsonValueKind.Null, listAnswer.GetProperty("latestEventId").ValueKind);
        Assert.Equal(0, listAnswer.GetProperty("jobs").GetArrayLength());
    }

    [Fact]
    public async Task Queries_AnUnknownQuery_Is400UnknownQuery_AndAReplayFromAnotherBootIsRefusedAsBootMismatch()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        using var client = factory.CreateClient();

        using var unknown = await PostAsync(client, QueriesPath, """{"jobType":"UnmatchedScan","query":"nope"}""");
        using var replay = await PostAsync(
            client,
            QueriesPath,
            """{"jobType":"UnmatchedScan","query":"replay","payload":{"ranges":[{"after":"1-0"}]}}""");

        Assert.Equal(JobEventErrorCodes.UnknownQuery, (await ReadAsync(unknown)).GetProperty("code").GetString());
        Assert.Equal(HttpStatusCode.Gone, replay.StatusCode);
        Assert.Equal(JobEventReplayError.BootMismatch, (await ReadAsync(replay)).GetProperty("code").GetString());
    }

    [Fact]
    public void OpenApi_ListsEachCommandAndQueryWithItsRequestAndResponseSchemas()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        var swaggerDocument = factory.Services.GetRequiredService<ISwaggerProvider>().GetSwagger("v1");
        using var textWriter = new StringWriter();
        swaggerDocument.SerializeAs(OpenApiSpecVersion.OpenApi3_0, new OpenApiJsonWriter(textWriter));
        using var document = JsonDocument.Parse(textWriter.ToString());
        var root = document.RootElement;

        var start = root.GetProperty("x-job-events").GetProperty("UnmatchedScan").GetProperty("commands").GetProperty("start");
        var schemas = root.GetProperty("components").GetProperty("schemas");

        Assert.Equal(typeof(UnmatchedScanStartCommand).FullName, start.GetProperty("request").GetString());
        Assert.True(schemas.TryGetProperty(start.GetProperty("request").GetString()!, out var request));
        Assert.True(request.GetProperty("properties").TryGetProperty("jobExternalId", out _));
        Assert.True(schemas.TryGetProperty(start.GetProperty("response").GetString()!, out var response));
        Assert.True(response.GetProperty("properties").TryGetProperty("acknowledgedBy", out _));
        Assert.True(root.GetProperty("paths").TryGetProperty(CommandsPath, out _));
        Assert.True(root.GetProperty("paths").TryGetProperty(QueriesPath, out _));
        // The envelope every command is sent in says whether it is the tab's first send or a resend
        var envelope = schemas.GetProperty(typeof(JobCommandEnvelope).FullName!).GetProperty("properties");
        Assert.Equal("boolean", envelope.GetProperty("resend").GetProperty("type").GetString());
        // Left out is a first send, and null is refused: documented as a plain boolean, not a nullable one
        Assert.False(envelope.GetProperty("resend").TryGetProperty("nullable", out var nullable) && nullable.GetBoolean());
        Assert.True(root.GetProperty("x-job-events").GetProperty("UnmatchedScan").GetProperty("queries").TryGetProperty("replay", out _));
    }

    // Listing, following, canceling and failing scans go through the job events only: a second way in would answer
    // without the browser and tab behind it
    [Fact]
    public void OpenApi_TheUnmatchedScans_HaveNoRoutesButTheStartAndTheResults()
    {
        using var factory = new Listenarr.Tests.Mocks.Hosting.ListenarrWebApplicationFactory();
        var swaggerDocument = factory.Services.GetRequiredService<ISwaggerProvider>().GetSwagger("v1");

        var scanRoutes = swaggerDocument.Paths.Keys
            .Where(path => path.Contains("unmatched", StringComparison.OrdinalIgnoreCase))
            .Order(StringComparer.Ordinal);

        Assert.Equal(
            [
                "/api/v1/rootfolders/unmatched-results/{jobExternalId}",
                "/api/v1/rootfolders/{id}/scan-unmatched",
                "/api/v1/rootfolders/{id}/unmatched",
            ],
            scanRoutes,
            StringComparer.OrdinalIgnoreCase);
    }

    private static async Task<HttpResponseMessage> PostAsync(HttpClient client, string path, string json)
    {
        using var tokenResponse = await client.GetAsync("/api/v1/antiforgery/token");
        tokenResponse.EnsureSuccessStatusCode();
        using var token = JsonDocument.Parse(await tokenResponse.Content.ReadAsStringAsync());
        using var request = new HttpRequestMessage(HttpMethod.Post, path)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("X-XSRF-TOKEN", token.RootElement.GetProperty("token").GetString());
        return await client.SendAsync(request);
    }

    private static async Task<JsonElement> ReadAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.Clone();
    }
}
