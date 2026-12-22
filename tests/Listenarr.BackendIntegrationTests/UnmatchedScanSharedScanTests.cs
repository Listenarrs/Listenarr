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
using System.Text.Json.Nodes;

using Xunit;

namespace Listenarr.BackendIntegrationTests;

/// <summary>
/// Who may act on a scan several tabs share, and what a joined tab's own id answers. No worker takes the scans from
/// the queue, so they stay queued until a test ends them.
/// </summary>
[Trait("Name", "UnmatchedScanSharedScanTests")]
[Trait("Category", "BackendIntegration")]
public sealed class UnmatchedScanSharedScanTests : BackendIntegrationTests
{
    private const string CommandsPath = "/api/v1/job-events/commands";
    private const string QueriesPath = "/api/v1/job-events/queries";
    // UnmatchedScanJob.MaxJoinedIds: the joiners a scan keeps (the tests project can't see the internal constant)
    private const int MaxJoiners = 100;
    private const string TabFailReason = "start-unanswered";

    protected override bool RunsUnmatchedScanWorker => false;

    [Fact]
    public async Task JobEventsFail_FromABrowserThatNeitherStartedNorJoinedTheScan_Is403NotAParticipant_AndTheScanKeepsRunning()
    {
        var importRootId = await ImportRootIdAsync();
        var scan = Guid.NewGuid();
        await StartAsync(importRootId, scan, TabOf(1));

        using var refused = await SendCommandAsync("fail", TabOf(2), FailPayload(scan));

        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        var error = JsonNode.Parse(await refused.Content.ReadAsStringAsync())!;
        Assert.Equal("not_a_participant", (string?)error["code"]);
        Assert.Equal("Queued", (string?)(await StatusAsync(scan))["status"]);
    }

    // The id of a scan that ended and is still held is a reused id when it comes as a first send
    [Fact]
    public async Task JobEventsStart_TheFirstSendOfTheScansOwnEndedId_Is409JobIdConflict()
    {
        var importRootId = await ImportRootIdAsync();
        var scan = Guid.NewGuid();
        await StartAsync(importRootId, scan, TabOf(1));
        using var canceled = await SendCommandAsync("cancel", TabOf(1), new JsonObject { ["jobExternalId"] = scan.ToString() });
        Assert.Equal(HttpStatusCode.OK, canceled.StatusCode);

        using var reused = await SendCommandAsync("start", TabOf(1), StartPayload(importRootId, scan));

        Assert.Equal(HttpStatusCode.Conflict, reused.StatusCode);
        Assert.Equal("job_id_conflict", (string?)JsonNode.Parse(await reused.Content.ReadAsStringAsync())!["code"]);
    }

    [Fact]
    public async Task JobEventsStart_AJoinPastTheCapOfJoiners_IsAnsweredJoined_ButTheJoinerIsNotAdded()
    {
        var importRootId = await ImportRootIdAsync();
        var scan = Guid.NewGuid();
        await StartAsync(importRootId, scan, TabOf(0));
        for (var joiner = 1; joiner <= MaxJoiners; joiner++)
            Assert.Equal("joined", (string?)(await StartAsync(importRootId, Guid.NewGuid(), TabOf(joiner)))["outcome"]);

        var past = await StartAsync(importRootId, Guid.NewGuid(), TabOf(MaxJoiners + 1));

        Assert.Equal("joined", (string?)past["outcome"]);
        Assert.Equal(scan.ToString(), (string?)past["jobExternalId"]);
        var joinedBy = (await StatusAsync(scan))["joinedBy"]!.AsArray();
        Assert.Equal(MaxJoiners, joinedBy.Count);
        Assert.DoesNotContain(joinedBy, origin => (string?)origin!["browserId"] == TabOf(MaxJoiners + 1).BrowserId);
    }

    // A joining tab gives up on its own start, not on the scan it joined
    [Fact]
    public async Task JobEventsFail_UnderAJoinedId_LeavesTheScanRunning_AndItsStatusAnswersFailedNamingTheScan()
    {
        var importRootId = await ImportRootIdAsync();
        var scan = Guid.NewGuid();
        var joinedId = Guid.NewGuid();
        await StartAsync(importRootId, scan, TabOf(1));
        Assert.Equal("joined", (string?)(await StartAsync(importRootId, joinedId, TabOf(2)))["outcome"]);

        using var failed = await SendCommandAsync("fail", TabOf(2), FailPayload(joinedId));

        Assert.Equal(HttpStatusCode.OK, failed.StatusCode);
        Assert.Equal("Failed", (string?)JsonNode.Parse(await failed.Content.ReadAsStringAsync())!["status"]);
        Assert.Equal("Queued", (string?)(await StatusAsync(scan))["status"]);
        var joined = await StatusAsync(joinedId);
        Assert.Equal("Failed", (string?)joined["status"]);
        Assert.Equal(joinedId.ToString(), (string?)joined["jobExternalId"]);
        Assert.Equal(scan.ToString(), (string?)joined["scanJobExternalId"]);
        Assert.Equal(TabFailReason, (string?)joined["errorReason"]);
    }

    private sealed record Tab(string BrowserId, string SessionId);

    // A distinct browser and tab per index, as the UUIDs the service requires
    private static Tab TabOf(int index) =>
        new(new Guid(index + 1, 0, 0, [0, 0, 0, 0, 0, 0, 0, 1]).ToString(), new Guid(index + 1, 1, 0, [0, 0, 0, 0, 0, 0, 0, 1]).ToString());

    private async Task<int> ImportRootIdAsync() =>
        (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;

    private async Task<JsonNode> StartAsync(int rootFolderId, Guid jobExternalId, Tab tab)
    {
        using var response = await SendCommandAsync("start", tab, StartPayload(rootFolderId, jobExternalId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
    }

    private async Task<JsonNode> StatusAsync(Guid jobExternalId)
    {
        using var response = await Host.SendAsync(
            HttpMethod.Post,
            QueriesPath,
            new JsonObject
            {
                ["jobType"] = "UnmatchedScan",
                ["query"] = "status",
                ["payload"] = new JsonObject { ["jobExternalId"] = jobExternalId.ToString() },
            });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
    }

    private Task<HttpResponseMessage> SendCommandAsync(string command, Tab tab, JsonObject payload) =>
        Host.SendAsync(
            HttpMethod.Post,
            CommandsPath,
            new JsonObject
            {
                ["browserId"] = tab.BrowserId,
                ["sessionId"] = tab.SessionId,
                ["jobType"] = "UnmatchedScan",
                ["command"] = command,
                ["resend"] = false,
                ["payload"] = payload,
            });

    private static JsonObject StartPayload(int rootFolderId, Guid jobExternalId) =>
        new() { ["rootFolderId"] = rootFolderId, ["jobExternalId"] = jobExternalId.ToString() };

    private static JsonObject FailPayload(Guid jobExternalId) =>
        new() { ["jobExternalId"] = jobExternalId.ToString(), ["reason"] = TabFailReason };
}
