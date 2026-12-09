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
/// Starting a Library Import scan: the browser may send a fallback UUID, to find the scan again when the answer (its id) is lost.
/// </summary>
[Trait("Name", "UnmatchedScanStartTests")]
[Trait("Category", "BackendIntegration")]
public sealed class UnmatchedScanStartTests : BackendIntegrationTests
{
    [Fact]
    public async Task ScanUnmatched_WithTheBrowsersFallbackUUID_RunsOnceUnderTheServersId_FoundByEither()
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;
        var path = $"/api/v1/rootfolders/{importRootId}/scan-unmatched";
        var fallbackUUID = Guid.NewGuid().ToString();

        var first = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["fallbackUUID"] = fallbackUUID });
        var again = await Host.SendJsonAsync(HttpMethod.Post, path, new JsonObject { ["fallbackUUID"] = fallbackUUID });

        var jobId = (string?)first["jobId"];
        Assert.True(Guid.TryParse(jobId, out _));
        Assert.NotEqual(fallbackUUID, jobId);
        Assert.Equal(jobId, (string?)again["jobId"]);
        var status = await Host.GetJsonAsync($"/api/v1/rootfolders/unmatched-jobs/{fallbackUUID}");
        Assert.Equal(jobId, (string?)status["jobId"]);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ScanUnmatched_WithoutAFallbackUUID_StillStarts(bool emptyObject)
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
    public async Task ScanUnmatched_AnInvalidFallbackUUID_IsABadRequest(string fallbackUUID)
    {
        var importRootId = (int)(await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName))["id"]!;

        using var response = await Host.SendAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{importRootId}/scan-unmatched",
            new JsonObject { ["fallbackUUID"] = fallbackUUID });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
