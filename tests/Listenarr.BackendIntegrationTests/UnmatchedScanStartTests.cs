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
/// Starting a Library Import scan: the browser may send the job id it picked, so a reload finds the scan again.
/// </summary>
[Trait("Name", "UnmatchedScanStartTests")]
[Trait("Category", "BackendIntegration")]
public sealed class UnmatchedScanStartTests : BackendIntegrationTests
{
    [Fact]
    public async Task ScanUnmatched_RunsUnderTheBrowsersJobId_OnceEvenWhenSentTwice()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
        var path = $"/api/v1/rootfolders/{importRootId}/scan-unmatched";
        var requested = Guid.NewGuid().ToString();

        var first = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobId"] = requested });
        var again = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["jobId"] = requested });

        Assert.Equal(requested, (string?)first["jobId"]);
        Assert.Equal(requested, (string?)again["jobId"]);
        var status = await Host.GetJsonAsync($"/api/v1/rootfolders/unmatched-jobs/{requested}");
        Assert.Equal(requested, (string?)status["jobId"]);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ScanUnmatched_WithoutAJobId_StillPicksItsOwnJobId(bool emptyObject)
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;

        // No body at all, or {}
        var started = await Host.SendJsonAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{importRootId}/scan-unmatched",
            emptyObject ? new JsonObject() : null);

        Assert.True(Guid.TryParse((string?)started["jobId"], out var jobId) && jobId != Guid.Empty);
    }

    [Theory]
    [InlineData("not-a-uuid")]
    [InlineData("00000000-0000-0000-0000-000000000000")]
    public async Task ScanUnmatched_AnInvalidJobId_IsABadRequest(string jobId)
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;

        using var response = await Host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{importRootId}/scan-unmatched",
            new JsonObject { ["jobId"] = jobId });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
