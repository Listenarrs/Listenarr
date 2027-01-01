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
    private static readonly TimeSpan ScanEndLimit = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan ScanPollInterval = TimeSpan.FromMilliseconds(50);

    // Held ended: the retry of a start whose scan is over is told how it ended (this endpoint can't tell a resend
    // from a first send, so a known id is answered as a resend). The scan is waited for, not guessed at
    [Fact]
    public async Task ScanUnmatched_TheSameIdAgainAfterItsScanEnded_Is409ToldHowItEnded()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
        var path = $"/api/v1/rootfolders/{importRootId}/scan-unmatched";
        var jobExternalId = Guid.NewGuid().ToString();
        await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = jobExternalId });
        var ended = await WaitForEndAsync(jobExternalId);

        using var again = await Host.SendAsync(HttpMethod.Post, path, new JsonObject { ["jobExternalId"] = jobExternalId });

        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        var conflict = JsonNode.Parse(await again.Content.ReadAsStringAsync())!;
        Assert.Equal("unmatched_scan_job_ended", (string?)conflict["code"]);
        Assert.Equal(jobExternalId, (string?)conflict["jobExternalId"]);
        Assert.Equal(ended, (string?)conflict["status"]);
    }

    // Polls the status until the scan is no longer queued or running, and returns how it ended
    private async Task<string> WaitForEndAsync(string jobExternalId)
    {
        using var limit = new CancellationTokenSource(ScanEndLimit);
        while (true)
        {
            var status = (string?)(await Host.ScanStatusAsync(Guid.Parse(jobExternalId)))["status"];
            if (status is not ("Queued" or "Processing")) return status!;
            await Task.Delay(ScanPollInterval, limit.Token);
        }
    }

    // The page failed a start the server never answered: the job is Failed for good, and the late start is refused
    [Fact]
    public async Task JobEventsFail_BeforeItsStart_RefusesTheLateStartWithAConflict()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
        var jobExternalId = Guid.NewGuid().ToString();

        using var failed = await Host.SendScanCommandAsync(
            "fail",
            new JsonObject { ["jobExternalId"] = jobExternalId, ["reason"] = "start-unanswered" });
        using var lateStart = await Host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{importRootId}/scan-unmatched",
            new JsonObject { ["jobExternalId"] = jobExternalId });
        var status = await Host.ScanStatusAsync(Guid.Parse(jobExternalId));

        Assert.Equal(HttpStatusCode.OK, failed.StatusCode);
        Assert.Equal("Failed", (string?)JsonNode.Parse(await failed.Content.ReadAsStringAsync())!["status"]);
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
    public async Task JobEventsFail_WithAReasonAPageMayNotSend_IsAnInvalidPayloadNamingTheReason(string? reason)
    {
        using var response = await Host.SendScanCommandAsync(
            "fail",
            new JsonObject { ["jobExternalId"] = Guid.NewGuid().ToString(), ["reason"] = reason });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
        Assert.Equal("invalid_payload", (string?)error["code"]);
        Assert.Equal("reason", (string?)error["fieldErrors"]![0]!["field"]);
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
