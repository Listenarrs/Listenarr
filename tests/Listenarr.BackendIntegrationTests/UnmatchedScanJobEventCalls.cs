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
/// The scan calls of the job event service: commands sent as a browser and its tab, and queries.
/// </summary>
internal static class UnmatchedScanJobEventCalls
{
    private const string CommandsPath = "/api/v1/job-events/commands";
    private const string QueriesPath = "/api/v1/job-events/queries";
    private const string JobType = "UnmatchedScan";

    public static readonly ScanTab DefaultTab =
        new("6f1f6d2a-3c3e-4b8a-9d57-0a1b2c3d4e5f", "0c4b8e1a-52d7-4f3b-8a69-1e2d3c4b5a69");

    public static Task<HttpResponseMessage> SendScanCommandAsync(
        this BackendIntegrationHost host,
        string command,
        JsonObject payload,
        ScanTab? tab = null,
        bool resend = false) =>
        host.SendAsync(
            HttpMethod.Post,
            CommandsPath,
            new JsonObject
            {
                ["browserId"] = (tab ?? DefaultTab).BrowserId,
                ["sessionId"] = (tab ?? DefaultTab).SessionId,
                ["jobType"] = JobType,
                ["command"] = command,
                ["resend"] = resend,
                ["payload"] = payload,
            });

    public static async Task<JsonNode> ScanStatusAsync(this BackendIntegrationHost host, Guid jobExternalId) =>
        await host.AskAsync("status", new JsonObject { ["jobExternalId"] = jobExternalId.ToString() });

    public static async Task<JsonArray> ListScansAsync(this BackendIntegrationHost host) =>
        (await host.AskAsync("list", new JsonObject()))["jobs"]!.AsArray();

    private static async Task<JsonNode> AskAsync(this BackendIntegrationHost host, string query, JsonObject payload)
    {
        using var response = await host.SendAsync(
            HttpMethod.Post,
            QueriesPath,
            new JsonObject { ["jobType"] = JobType, ["query"] = query, ["payload"] = payload });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return JsonNode.Parse(await response.Content.ReadAsStringAsync())!;
    }
}

/// <summary>A browser and one of its tabs, by the ids the service requires (UUIDs).</summary>
internal sealed record ScanTab(string BrowserId, string SessionId);
