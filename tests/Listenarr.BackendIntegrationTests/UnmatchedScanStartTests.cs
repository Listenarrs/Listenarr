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
    public async Task ScanUnmatched_WithTheBrowsersJobUUIDExternal_RunsOnce_AndIsKnownByThatUUID()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
        var path = $"/api/v1/rootfolders/{importRootId}/scan-unmatched";
        var jobUUIDExternal = Guid.NewGuid().ToString();

        var first = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobUUID"] = jobUUIDExternal });
        var again = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobUUID"] = jobUUIDExternal });
        var status = await Host.GetJsonAsync($"/api/v1/rootfolders/unmatched-jobs/{jobUUIDExternal}");

        foreach (var answer in new[] { first, again, status })
        {
            Assert.Equal(jobUUIDExternal, (string?)answer["jobUUID"]);
            Assert.Null(answer["jobId"]);
        }
    }

    // The job UUID is the start's idempotency key: a start without one is refused
    [Theory]
    [InlineData(null)]
    [InlineData("{}")]
    [InlineData("not-a-uuid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public async Task ScanUnmatched_WithoutAValidJobUUIDExternal_IsABadRequest(string? jobUUIDExternal)
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;

        using var response = await Host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{importRootId}/scan-unmatched",
            jobUUIDExternal switch
            {
                null => null,
                "{}" => new JsonObject(),
                _ => new JsonObject { ["jobUUID"] = jobUUIDExternal }
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
