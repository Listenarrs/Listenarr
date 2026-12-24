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
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Qbittorrent
{
    internal sealed class QbittorrentImportItemResolver(ILogger logger)
    {
        public async Task<DownloadClientItem> GetImportItemAsync(
            DownloadClientConfiguration client,
            DownloadClientItem item,
            CancellationToken ct = default)
        {
            var result = item.Clone();

            if (!string.IsNullOrEmpty(result.OutputPath))
            {
                logger.LogDebug("Using existing OutputPath for import");
                return result;
            }

            var hash = result.DownloadId.ToLowerInvariant();
            var resolved = await ResolveTorrentFilesAsync(client, hash, ct);
            if (resolved == null)
            {
                return result;
            }

            var outputPath = QbittorrentImportPathResolver.ResolveContentPath(
                resolved.Value.SavePath, resolved.Value.Files);
            if (string.IsNullOrEmpty(outputPath))
            {
                logger.LogWarning("Unable to resolve content path from torrent files");
                return result;
            }

            result.OutputPath = outputPath;
            logger.LogInformation("Resolved torrent import path");
            return result;
        }

        public async Task<QueueItem> GetImportItemAsync(
            DownloadClientConfiguration client,
            Download download,
            QueueItem queueItem,
            CancellationToken ct = default)
        {
            var result = queueItem.Clone();
            string? resolvedExistingContentPath = null;

            if (!string.IsNullOrEmpty(result.ContentPath))
            {
                var localPath = result.ContentPath;
                if (!string.IsNullOrWhiteSpace(localPath))
                {
                    result.ContentPath = localPath;
                    resolvedExistingContentPath = localPath;
                }

                logger.LogDebug("Using existing ContentPath for import");
            }

            var hash = download.Metadata?.GetValueOrDefault("TorrentHash")?.ToString();
            if (string.IsNullOrWhiteSpace(hash))
            {
                hash = queueItem.Id;
            }

            if (string.IsNullOrEmpty(hash))
            {
                logger.LogWarning("No torrent hash found in download metadata for download {DownloadId}", download.Id);
                return result;
            }

            var resolved = await ResolveTorrentFilesAsync(client, hash, ct);
            if (resolved == null)
            {
                return result;
            }

            var outputPath = QbittorrentImportPathResolver.ResolveContentPath(
                resolved.Value.SavePath, resolved.Value.Files);
            if (string.IsNullOrEmpty(outputPath) && string.IsNullOrWhiteSpace(resolvedExistingContentPath))
            {
                logger.LogWarning("Unable to resolve content path from torrent files");
                return result;
            }

            result.SourceFiles = QbittorrentImportPathResolver.TranslateSourceFiles(
                QbittorrentImportPathResolver.BuildSourceFiles(
                    resolved.Value.SavePath, resolved.Value.Files));
            if (!string.IsNullOrWhiteSpace(outputPath))
            {
                result.ContentPath = outputPath;
            }

            logger.LogInformation("Resolved torrent import path");
            return result;
        }

        private async Task<(string SavePath, List<Dictionary<string, JsonElement>> Files)?> ResolveTorrentFilesAsync(
            DownloadClientConfiguration client,
            string hash,
            CancellationToken ct)
        {
            try
            {
                var baseUrl = QBittorrentHelpers.BuildBaseUrl(client);
                using var httpClient = QbittorrentCookieSession.CreateClient();
                using var loginData = QbittorrentCookieSession.CreateLoginContent(client);

                using var loginResp = await HttpDiagnosticContext.SendQbittorrentAsync(httpClient, HttpMethod.Post, $"{baseUrl}/api/v2/auth/login", DiagnosticHttpRoute.QbittorrentLogin, client, ct, loginData);
                if (!loginResp.IsSuccessStatusCode && loginResp.StatusCode != HttpStatusCode.Forbidden)
                {
                    logger.LogWarning("qBittorrent login failed for import resolution");
                    return null;
                }

                using var filesResp = await HttpDiagnosticContext.SendQbittorrentAsync(httpClient, HttpMethod.Get, $"{baseUrl}/api/v2/torrents/files?hash={Uri.EscapeDataString(hash)}", DiagnosticHttpRoute.QbittorrentFiles, client, ct);
                if (!filesResp.IsSuccessStatusCode)
                {
                    logger.LogWarning("Failed to query torrent files");
                    return null;
                }

                var filesJson = await filesResp.Content.ReadAsStringAsync(ct);
                var files = JsonSerializer.Deserialize<List<Dictionary<string, JsonElement>>>(filesJson);

                if (files == null || !files.Any())
                {
                    logger.LogDebug("No files found for torrent");
                    return null;
                }

                using var propsResp = await HttpDiagnosticContext.SendQbittorrentAsync(httpClient, HttpMethod.Get, $"{baseUrl}/api/v2/torrents/properties?hash={Uri.EscapeDataString(hash)}", DiagnosticHttpRoute.QbittorrentProperties, client, ct);
                if (!propsResp.IsSuccessStatusCode)
                {
                    logger.LogWarning("Failed to query torrent properties");
                    return null;
                }

                var propsJson = await propsResp.Content.ReadAsStringAsync(ct);
                var props = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(propsJson);
                var savePath = props?.TryGetValue("save_path", out var savePathEl) is true
                    ? savePathEl.GetString() ?? string.Empty
                    : string.Empty;

                if (string.IsNullOrEmpty(savePath))
                {
                    logger.LogWarning("No save_path found for torrent");
                    return null;
                }

                if (QbittorrentImportPathResolver.HasUnusableFileMetadata(files))
                {
                    var recovered = await QbittorrentCompatibilityDetector.RecoverSelectedFilesAsync(
                        httpClient, baseUrl, props, hash, files, ct);
                    if (recovered == null || recovered.Count == 0) return null;

                    // The import caller synthesizes a "completed" queue item. Verify the
                    // current torrent itself before overriding unusable per-file metadata.
                    using var infoResp = await httpClient.GetAsync(
                        $"{baseUrl}/api/v2/torrents/info?hashes={Uri.EscapeDataString(hash)}", ct);
                    if (!infoResp.IsSuccessStatusCode)
                    {
                        return null;
                    }

                    var infoJson = await infoResp.Content.ReadAsStringAsync(ct);
                    var torrents = JsonSerializer.Deserialize<List<Dictionary<string, JsonElement>>>(infoJson);
                    var matches = torrents?.Where(torrent =>
                        torrent.TryGetValue("hash", out var hashElement)
                        && hashElement.ValueKind == JsonValueKind.String
                        && string.Equals(hashElement.GetString(), hash, StringComparison.OrdinalIgnoreCase)).ToList();
                    if (matches?.Count != 1
                        || QbittorrentResponseMapper.MapQueueItem(matches[0], client, files).Status != "completed")
                    {
                        return null;
                    }

                    files = recovered;
                    logger.LogInformation("Recovered native selected files for completed rdt-client torrent {Hash}", hash);
                }

                return (savePath, files);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogError("Error resolving import item for torrent Failure={Failure}", ExceptionLogDiagnostics.Describe(ex));
                return null;
            }
        }
    }
}
