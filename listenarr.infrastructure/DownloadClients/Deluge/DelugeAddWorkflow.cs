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
    internal sealed class DelugeAddWorkflow(
        DelugeRpcClient rpcClient,
        ILogger logger)
    {
        public async Task<DownloadClientSubmissionResult> AddAsync(
            DownloadClientConfiguration client,
            PreparedDownloadSubmission submission,
            CancellationToken ct = default)
        {
            ArgumentNullException.ThrowIfNull(client);
            if (submission is not PreparedTorrentSubmission torrent)
            {
                throw new DownloadClientSubmissionException("Deluge requires a prepared torrent submission.");
            }

            if (torrent.TorrentBytes is not { Length: > 0 } && string.IsNullOrWhiteSpace(torrent.MagnetUri))
            {
                throw new DownloadClientSubmissionException("Deluge requires prepared torrent bytes or a magnet link.");
            }

            var category = DownloadClientCategoryFilter.GetConfiguredCategory(client);
            await rpcClient.EnsureLabelAsync(client, category, ct);
            var options = BuildTorrentOptions(client);
            string? id = null;

            if (torrent.TorrentBytes != null && torrent.TorrentBytes.Length > 0)
            {
                var filename = SanitizeTorrentFileName(torrent.FileName ?? torrent.Title) + ".torrent";
                var res = await rpcClient.InvokeAsync(client, "core.add_torrent_file", [filename, Convert.ToBase64String(torrent.TorrentBytes), options], ct);
                id = res.ValueKind == JsonValueKind.String ? res.GetString() : null;
            }
            else
            {
                var uri = DownloadClientUriBuilder.NormalizeMagnetLink(torrent.MagnetUri);
                var res = await rpcClient.InvokeAsync(client, "core.add_torrent_magnet", [uri, options], ct);
                id = res.ValueKind == JsonValueKind.String ? res.GetString() : null;
            }

            if (string.IsNullOrWhiteSpace(id))
            {
                throw new DownloadClientSubmissionException("Deluge did not return a verified torrent identifier.");
            }

            if (!string.IsNullOrWhiteSpace(category))
            {
                try
                {
                    await rpcClient.InvokeAsync(client, "label.set_torrent", [id, category], ct);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException && ex is not StackOverflowException)
                {
                    // A lost label/plugin after preflight must not leave an invisible torrent.
                    // Remove only this successful add, retaining its downloaded data.
                    using var cleanup = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                    try
                    {
                        var removed = await rpcClient.InvokeAsync(client, "core.remove_torrent", [id, false], cleanup.Token);
                        if (removed.ValueKind == JsonValueKind.False)
                        {
                            throw new InvalidOperationException("Deluge refused to remove the unlabeled torrent.");
                        }
                    }
                    catch (Exception cleanupError) when (cleanupError is not OutOfMemoryException && cleanupError is not StackOverflowException)
                    {
                        logger.LogWarning("Unable to roll back unlabeled Deluge torrent. Failure={Failure}", ExceptionLogDiagnostics.Describe(cleanupError));
                        throw new DownloadClientSubmissionException("Deluge added the torrent but could not label or remove it. Check the torrent in Deluge before retrying.", ex);
                    }

                    ct.ThrowIfCancellationRequested();
                    throw new DownloadClientSubmissionException("Unable to apply the Deluge category. The added torrent was removed without deleting its data; check the Label plugin before retrying.", ex);
                }
            }

            return new DownloadClientSubmissionResult(id, torrent.InfoHash);
        }

        private static Dictionary<string, object> BuildTorrentOptions(DownloadClientConfiguration client)
        {
            var options = new Dictionary<string, object>();
            if (!string.IsNullOrWhiteSpace(client.DownloadPath))
            {
                options["download_location"] = client.DownloadPath;
            }
            var addPaused = GetSetting(client, "addPaused") ?? GetSetting(client, "AddPaused");
            if (bool.TryParse(addPaused, out var paused))
            {
                options["add_paused"] = paused;
            }
            return options;
        }

        private static string? GetSetting(DownloadClientConfiguration c, string key) =>
            c.Settings != null && c.Settings.TryGetValue(key, out var v) ? v?.ToString() : null;

        private static string SanitizeTorrentFileName(string? title) =>
            string.Join("_", (title ?? "listenarr").Split(Path.GetInvalidFileNameChars(), StringSplitOptions.RemoveEmptyEntries)).Trim();

    }
}
