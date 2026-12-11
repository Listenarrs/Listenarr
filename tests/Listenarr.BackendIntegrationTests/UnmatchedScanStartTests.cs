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
/// Starting a Library Import scan: the browser names the job with a UUID it makes, and knows it by that UUID only.
/// </summary>
[Trait("Name", "UnmatchedScanStartTests")]
[Trait("Category", "BackendIntegration")]
public sealed class UnmatchedScanStartTests : BackendIntegrationTests
{
    [Fact]
    public async Task ScanUnmatched_SentTwiceWithTheBrowsersJobExternalId_AnswersThatUUID_NeverAJobId()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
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
        // How the start went: its own job, so it runs or waits, never joined; the same start again is still its own
        Assert.Contains((string?)first["outcome"], new[] { "started", "queued" });
        Assert.Contains((string?)again["outcome"], new[] { "started", "queued" });
    }

    // A start of a folder already scanned under another id joins that scan, and says which one blocks it
    [Fact]
    public async Task ScanUnmatched_TheFolderAlreadyScannedUnderAnotherId_AnswersJoinedWithTheFirstScansId()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
        var path = $"/api/v1/rootfolders/{importRootId}/scan-unmatched";
        var first = Guid.NewGuid().ToString();

        var started = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = first });
        var joined = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = Guid.NewGuid().ToString() });

        // The scan may already have ended on a small folder: then it is a new start, not a join
        if ((string?)joined["outcome"] == "joined")
        {
            Assert.Equal(first, (string?)joined["jobExternalId"]);
            Assert.NotNull(joined["blockedBy"]?["rootFolderPath"]);
            Assert.NotNull(joined["blockedBy"]?["startedAt"]);
        }
        Assert.Equal(first, (string?)started["jobExternalId"]);
    }

    // The page failed a start the server never answered: the job is Failed for good, and the late start is refused
    [Fact]
    public async Task FailUnmatchedScan_BeforeItsStart_RefusesTheLateStartWithAConflict()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
        var jobExternalId = Guid.NewGuid().ToString();

        var failed = await Host.SendJsonAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/unmatched-jobs/{jobExternalId}/fail",
            new JsonObject { ["reason"] = "start-unanswered" });
        using var lateStart = await Host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{importRootId}/scan-unmatched",
            new JsonObject { ["jobExternalId"] = jobExternalId });
        var status = await Host.GetJsonAsync($"/api/v1/rootfolders/unmatched-jobs/{jobExternalId}");

        Assert.Equal("Failed", (string?)failed["status"]);
        Assert.Equal(HttpStatusCode.Conflict, lateStart.StatusCode);
        var conflict = JsonNode.Parse(await lateStart.Content.ReadAsStringAsync())!;
        Assert.Equal("unmatched_scan_job_ended", (string?)conflict["code"]);
        Assert.Equal("Failed", (string?)conflict["status"]);
        Assert.Equal("start-unanswered", (string?)conflict["errorReason"]);
        Assert.Equal("Failed", (string?)status["status"]);
        Assert.Equal("start-unanswered", (string?)status["errorReason"]);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("scan-failed")]
    [InlineData("because")]
    public async Task FailUnmatchedScan_WithAReasonAPageMayNotSend_IsABadRequest(string? reason)
    {
        using var response = await Host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/unmatched-jobs/{Guid.NewGuid()}/fail",
            reason == null ? new JsonObject() : new JsonObject { ["reason"] = reason });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("unmatched_scan_fail_reason_invalid", (string?)JsonNode.Parse(await response.Content.ReadAsStringAsync())!["code"]);
    }

    // The job external id is the start's idempotency key: a start without one is refused
    [Theory]
    [InlineData(null)]
    [InlineData("{}")]
    [InlineData("not-a-uuid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public async Task ScanUnmatched_WithoutAValidJobExternalId_IsABadRequest(string? jobExternalId)
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;

        using var response = await Host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{importRootId}/scan-unmatched",
            jobExternalId switch
            {
                null => null,
                "{}" => new JsonObject(),
                _ => new JsonObject { ["jobExternalId"] = jobExternalId }
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
