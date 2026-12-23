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
/// Starting a Library Import scan while it surely stays active: no worker takes the scans from the queue, so
/// they stay queued until the test cancels them. Nothing here depends on how fast a scan runs.
/// </summary>
[Trait("Name", "UnmatchedScanActiveStartTests")]
[Trait("Category", "BackendIntegration")]
public sealed class UnmatchedScanActiveStartTests : BackendIntegrationTests
{
    private const string CommandsPath = "/api/v1/job-events/commands";
    private const string BrowserId = "6f1f6d2a-3c3e-4b8a-9d57-0a1b2c3d4e5f";
    private const string SessionId = "0c4b8e1a-52d7-4f3b-8a69-1e2d3c4b5a69";

    protected override bool RunsUnmatchedScanWorker => false;

    [Fact]
    public async Task ScanUnmatched_SentTwiceWithTheBrowsersJobExternalId_AnswersThatUUID_NeverAJobId()
    {
        var importRootId = await ImportRootIdAsync();
        var path = $"/api/v1/rootfolders/{importRootId}/scan-unmatched";
        var jobExternalId = Guid.NewGuid().ToString();

        var first = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = jobExternalId });
        var again = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = jobExternalId });
        var status = await Host.GetJsonAsync($"/api/v1/rootfolders/unmatched-jobs/{jobExternalId}");

        foreach (var answer in new[] { first, again, status })
        {
            Assert.Equal(jobExternalId, (string?)answer["jobExternalId"]);
            Assert.Null(answer["jobId"]);
        }

        // Its own job, never joined, and still queued: nothing took it
        Assert.Equal("started", (string?)first["outcome"]);
        Assert.Equal("started", (string?)again["outcome"]);
        Assert.Equal("Queued", (string?)status["status"]);
    }

    // A start of a folder already scanned under another id joins that scan, and says which one blocks it
    [Fact]
    public async Task ScanUnmatched_TheFolderAlreadyScannedUnderAnotherId_AnswersJoinedWithTheFirstScansId()
    {
        var importRootId = await ImportRootIdAsync();
        var path = $"/api/v1/rootfolders/{importRootId}/scan-unmatched";
        var first = Guid.NewGuid().ToString();

        var started = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = first });
        var joined = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = Guid.NewGuid().ToString() });

        Assert.Equal(first, (string?)started["jobExternalId"]);
        Assert.Equal("joined", (string?)joined["outcome"]);
        Assert.Equal(first, (string?)joined["jobExternalId"]);
        Assert.NotNull(joined["blockedBy"]?["rootFolderPath"]);
        Assert.NotNull(joined["blockedBy"]?["startedAt"]);
    }

    // The joining start's answer was lost while the joined scan ended: its resend is told how that scan ended and
    // starts nothing, and the first send of that id is a reused id
    [Fact]
    public async Task JobEventsStart_AJoiningStartResentAfterTheJoinedScanEnded_IsTold409JobEnded_NamingThatScan()
    {
        var importRootId = await ImportRootIdAsync();
        var scan = Guid.NewGuid();
        var joiner = Guid.NewGuid();
        var started = await StartAsync(importRootId, scan, resend: false);
        var joined = await StartAsync(importRootId, joiner, resend: false);
        Assert.Equal("started", (string?)started["outcome"]);
        Assert.Equal("joined", (string?)joined["outcome"]);
        Assert.Equal(scan.ToString(), (string?)joined["jobExternalId"]);
        // The job event service tells the joined scan's status in blockedBy (the old scan-unmatched answer does
        // not): no worker takes the scan here, so it is still Queued, cased like the other statuses
        Assert.Equal("Queued", (string?)joined["blockedBy"]?["status"]);
        using var cancel = await Host.SendAsync(
            HttpMethod.Post,
            CommandsPath,
            Command("cancel", new JsonObject { ["jobExternalId"] = scan.ToString() }, resend: false));
        Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);

        // Held ended: the resend is told how it ended, the first send is a reused id
        using var resent = await StartResponseAsync(importRootId, joiner, resend: true);
        using var first = await StartResponseAsync(importRootId, joiner, resend: false);

        Assert.Equal(HttpStatusCode.Conflict, resent.StatusCode);
        var ended = JsonNode.Parse(await resent.Content.ReadAsStringAsync())!;
        Assert.Equal("job_ended", (string?)ended["code"]);
        Assert.Equal(joiner.ToString(), (string?)ended["details"]!["jobExternalId"]);
        Assert.Equal(scan.ToString(), (string?)ended["details"]!["scanJobExternalId"]);
        Assert.Equal("Canceled", (string?)ended["details"]!["status"]);
        Assert.Equal(HttpStatusCode.Conflict, first.StatusCode);
        var reused = JsonNode.Parse(await first.Content.ReadAsStringAsync())!;
        Assert.Equal("job_id_conflict", (string?)reused["code"]);
        Assert.DoesNotContain("another root folder", (string?)reused["message"]);
    }

    private async Task<int> ImportRootIdAsync() =>
        (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;

    private async Task<JsonNode> StartAsync(int rootFolderId, Guid jobExternalId, bool resend)
    {
        using var response = await StartResponseAsync(rootFolderId, jobExternalId, resend);
        return JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
    }

    private Task<HttpResponseMessage> StartResponseAsync(int rootFolderId, Guid jobExternalId, bool resend) =>
        Host.SendAsync(
            HttpMethod.Post,
            CommandsPath,
            Command(
                "start",
                new JsonObject { ["rootFolderId"] = rootFolderId, ["jobExternalId"] = jobExternalId.ToString() },
                resend));

    private static JsonObject Command(string command, JsonObject payload, bool resend) =>
        new()
        {
            ["browserId"] = BrowserId,
            ["sessionId"] = SessionId,
            ["jobType"] = "UnmatchedScan",
            ["command"] = command,
            ["resend"] = resend,
            ["payload"] = payload,
        };
}
