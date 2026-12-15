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
using Listenarr.Domain.Common;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Deluge
{
    internal sealed class DelugeImportItemResolver(
        DelugeRpcClient rpcClient,
        ILogger logger)
    {
        private static readonly string[] StatusKeys =
        [
            "name", "total_size", "total_done", "progress", "download_payload_rate", "eta", "state",
            "save_path", "label", "ratio", "num_seeds", "num_peers", "time_added", "files", "message"
        ];

        public async Task<DownloadClientItem> GetImportItemAsync(
            DownloadClientConfiguration client,
            DownloadClientItem item,
            CancellationToken ct = default)
        {
            var torrent = await TryGetTorrentAsync(client, item.DownloadId, ct);
            if (torrent == null)
            {
                throw new DownloadClientAdapterPollingException("Deluge no longer reports the torrent; refusing to import from an unverified cached path.");
            }

            var result = item.Clone();
            var savePath = torrent.Value.TryGetProperty("save_path", out var savePathProp) ? savePathProp.GetString() : null;
            var name = torrent.Value.TryGetProperty("name", out var nameProp) ? nameProp.GetString() : null;

            if (!string.IsNullOrEmpty(savePath))
            {
                result.OutputPath = FileUtils.CombineExternalPath(savePath, name);
            }

            return result;
        }

        public async Task<QueueItem> GetImportItemAsync(
            DownloadClientConfiguration client,
            Download download,
            QueueItem queueItem,
            CancellationToken ct = default)
        {
            var result = queueItem.Clone();
            var externalId = download.GetExternalId();
            var hash = string.IsNullOrWhiteSpace(externalId) ? queueItem.Id : externalId;

            if (string.IsNullOrEmpty(hash))
            {
                return result;
            }

            var torrent = await TryGetTorrentAsync(client, hash, ct);
            if (torrent == null)
            {
                throw new DownloadClientAdapterPollingException("Deluge no longer reports the torrent; refusing to import from an unverified cached path.");
            }

            result.Id = hash;

            var savePath = torrent.Value.TryGetProperty("save_path", out var savePathProp) ? savePathProp.GetString() : null;
            var name = torrent.Value.TryGetProperty("name", out var nameProp) ? nameProp.GetString() : null;
            var state = torrent.Value.TryGetProperty("state", out var stateProp) ? stateProp.GetString() : null;
            var total = torrent.Value.TryGetProperty("total_size", out var size) && size.TryGetInt64(out var totalBytes) ? totalBytes : 0;
            var done = torrent.Value.TryGetProperty("total_done", out var completed) && completed.TryGetInt64(out var doneBytes) ? doneBytes : 0;

            if (!string.IsNullOrEmpty(savePath))
            {
                result.ContentPath = FileUtils.CombineExternalPath(savePath, name);
            }

            if (!string.IsNullOrEmpty(name))
            {
                result.Title = name;
            }

            if (!string.IsNullOrEmpty(state))
            {
                result.Status = DelugeQueueFetchWorkflow.MapStatus(state, total, done).ToString().ToLowerInvariant();
            }

            if (!string.IsNullOrEmpty(savePath) && torrent.Value.TryGetProperty("files", out var filesProp) && filesProp.ValueKind == JsonValueKind.Array)
            {
                var filesList = new List<string>();
                foreach (var file in filesProp.EnumerateArray())
                {
                    if (file.TryGetProperty("path", out var pathProp) && pathProp.ValueKind == JsonValueKind.String)
                    {
                        var relPath = pathProp.GetString();
                        if (!string.IsNullOrWhiteSpace(relPath))
                        {
                            filesList.Add(FileUtils.CombineExternalPath(savePath, relPath));
                        }
                    }
                }
                result.SourceFiles = filesList;
            }

            return result;
        }

        private async Task<JsonElement?> TryGetTorrentAsync(
            DownloadClientConfiguration client,
            string torrentId,
            CancellationToken ct)
        {
            try
            {
                var res = await rpcClient.InvokeAsync(client, "web.update_ui", [StatusKeys, new Dictionary<string, object>()], ct);
                if (res.TryGetProperty("torrents", out var torrents) && torrents.ValueKind == JsonValueKind.Object)
                {
                    if (torrents.TryGetProperty(torrentId, out var torrent))
                    {
                        return torrent.Clone();
                    }
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogWarning("Error resolving import item for Deluge torrent {TorrentId} Failure={Failure}", torrentId, ExceptionLogDiagnostics.Describe(ex));
                throw new DownloadClientAdapterPollingException("Unable to verify the current Deluge import source.", ex);
            }

            return null;
        }
    }
}
