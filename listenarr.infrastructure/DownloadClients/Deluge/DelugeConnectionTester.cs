/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Deluge
{
    internal sealed class DelugeConnectionTester(
        DelugeRpcClient rpcClient,
        ILogger logger)
    {
        public async Task<(bool Success, string Message)> TestConnectionAsync(
            DownloadClientConfiguration client,
            CancellationToken ct = default)
        {
            try
            {
                var connected = await rpcClient.InvokeAsync(client, "web.connected", [], ct);
                if (connected.ValueKind == JsonValueKind.True)
                {
                    await rpcClient.EnsureLabelAsync(client, DownloadClientCategoryFilter.GetConfiguredCategory(client), ct, create: false);
                    var postImportCategory = client.Settings.GetValueOrDefault("postImportCategory")?.ToString()?.Trim();
                    await rpcClient.EnsureLabelAsync(client, postImportCategory, ct, create: false);
                    return (true, "Deluge: connected to Web UI and daemon");
                }
                return (false, "Deluge: unexpected JSON-RPC response");
            }
            catch (UnauthorizedAccessException ex)
            {
                logger.LogDebug("Deluge authentication failed for client {ClientId} Failure={Failure}", LogRedaction.SanitizeText(client?.Id ?? client?.Name ?? client?.Type), ExceptionLogDiagnostics.Describe(ex));
                return (false, "Deluge: authentication failed (check Web UI password)");
            }
            catch (DownloadClientSubmissionException ex) when (ex.Message is DelugeRpcClient.InvalidLabelMessage or DelugeRpcClient.MissingLabelPluginMessage)
            {
                // Only these exact, code-owned configuration errors may be shown to the caller.
                return (false, ex.Message);
            }
            catch (TaskCanceledException)
            {
                return (false, "Deluge: connection timed out");
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogDebug("Deluge test failed for client {ClientId} Failure={Failure}", LogRedaction.SanitizeText(client?.Id ?? client?.Name ?? client?.Type), ExceptionLogDiagnostics.Describe(ex));
                return (false, "Deluge: connection failed");
            }
        }
    }
}
