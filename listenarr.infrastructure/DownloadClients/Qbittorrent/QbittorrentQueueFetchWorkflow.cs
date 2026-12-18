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
using Polly.CircuitBreaker;

namespace Listenarr.Infrastructure.DownloadClients.Qbittorrent
{
    internal sealed class QbittorrentQueueFetchWorkflow(
        IHttpClientFactory httpClientFactory,
        QbittorrentAuthSession authSession,
        ILogger<QbittorrentAdapter> logger,
        string clientType)
    {
        private static readonly JsonSerializerOptions s_completeSnapshotJson = new() { AllowDuplicateProperties = false };

        public async Task<List<QueueItem>> GetQueueAsync(DownloadClientConfiguration client, List<string> ids, CancellationToken ct = default, bool ignoreCategory = false)
            => (await GetQueueSnapshotAsync(client, ids, ct, ignoreCategory)).Items;

        public async Task<DownloadClientQueueSnapshot> GetQueueSnapshotAsync(DownloadClientConfiguration client, List<string> ids, CancellationToken ct = default, bool ignoreCategory = false)
        {
            var items = new List<QueueItem>();
            if (client == null) return DownloadClientQueueSnapshot.Complete(items);

            // Cleared whenever the client may hold torrents that did not make it into items.
            var isComplete = true;

            try
            {
                var baseUrl = QBittorrentHelpers.BuildBaseUrl(client);
                using var httpClient = httpClientFactory.CreateClient(clientType);
                try
                {
                    await authSession.LoginAsync(httpClient, client, ct);
                }
                catch (QbittorrentException exception)
                {
                    var message = $"qBittorrent authentication failed for client {LogRedaction.SanitizeText(client.Id)}.";
                    logger.LogWarning("qBittorrent authentication failed for client {ClientId} Failure={Failure}", LogRedaction.SanitizeText(client.Id), ExceptionLogDiagnostics.Describe(exception));
                    throw new DownloadClientAdapterPollingException(message, exception);
                }

                // Limit fields returned to reduce memory usage.
                var fields = ignoreCategory
                    ? "hash"
                    : "name,progress,size,downloaded,dlspeed,eta,state,hash,added_on,num_seeds,num_leechs,ratio,save_path";
                // Tracked lookups for orphan cleanup ignore the category, so a tracked
                // torrent stays visible after its category changes. Display and
                // discovery keep the category filter.
                var categoryFilter = ignoreCategory
                    ? string.Empty
                    : QBittorrentHelpers.BuildCategoryParameter(client.Settings, "&");

                var category = client.Settings?.TryGetValue("category", out var categoryObj) is true
                    ? categoryObj?.ToString()
                    : null;
                QBittorrentHelpers.LogCategoryFiltering(logger, category);

                // Display requests intentionally fetch a broad snapshot. ID-filtered monitor
                // requests use qBittorrent's hashes parameter so large queues do not become
                // unnecessary full snapshots.
                var hashesFilter = ids.Count > 0
                    ? $"&hashes={Uri.EscapeDataString(string.Join('|', ids.Select(id => id.ToLowerInvariant())))}"
                    : string.Empty;

                using var torrentsResp = await HttpDiagnosticContext.SendQbittorrentAsync(httpClient, HttpMethod.Get, $"{baseUrl}/api/v2/torrents/info?fields={Uri.EscapeDataString(fields)}{categoryFilter}{hashesFilter}", DiagnosticHttpRoute.QbittorrentInfo, client, ct);
                if (!torrentsResp.IsSuccessStatusCode)
                {
                    var message = $"qBittorrent queue request failed with status {torrentsResp.StatusCode} for client {LogRedaction.SanitizeText(client.Id)}.";
                    logger.LogWarning("qBittorrent queue request failed with status {Status} for client {ClientId}", torrentsResp.StatusCode, LogRedaction.SanitizeText(client.Id));
                    throw new DownloadClientAdapterPollingException(message);
                }

                var json = await torrentsResp.Content.ReadAsStringAsync(ct);
                if (string.IsNullOrWhiteSpace(json))
                {
                    var message = $"qBittorrent returned an empty queue response for client {LogRedaction.SanitizeText(client.Id)}.";
                    logger.LogWarning("qBittorrent returned an empty queue response for client {ClientId}", LogRedaction.SanitizeText(client.Id));
                    throw new DownloadClientAdapterPollingException(message);
                }

                var jsonOptions = ids.Count == 0 || ignoreCategory ? s_completeSnapshotJson : null;
                var torrents = JsonSerializer.Deserialize<List<Dictionary<string, JsonElement>>>(json, jsonOptions);
                if (torrents == null)
                {
                    var message = $"qBittorrent returned an invalid queue response for client {LogRedaction.SanitizeText(client.Id)}.";
                    logger.LogWarning("qBittorrent returned an invalid queue response for client {ClientId}", LogRedaction.SanitizeText(client.Id));
                    throw new DownloadClientAdapterPollingException(message);
                }

                foreach (var torrent in torrents)
                {
                    if (torrent == null || !torrent.TryGetValue("hash", out var hashEl) ||
                        hashEl.ValueKind != JsonValueKind.String || hashEl.GetString() is not { } hash ||
                        string.IsNullOrWhiteSpace(hash))
                    {
                        if (ignoreCategory)
                        {
                            throw new DownloadClientAdapterPollingException("qBittorrent returned a tracked lookup entry with no readable hash.");
                        }

                        isComplete = false;
                        continue;
                    }

                    if (ignoreCategory)
                    {
                        items.Add(new QueueItem { Id = hash });
                        continue;
                    }

                    // One torrent that cannot be read must not take the rest of the response with
                    // it. Without this, an exception raised while mapping torrent N escapes the
                    // loop and is caught only by the handler below, so torrents N..end are dropped
                    // while the poll still reports itself as a healthy live snapshot: the queue
                    // simply appears shorter, with nothing to say a row was lost.
                    //
                    // HttpRequestException is excluded on purpose. The per-torrent files request
                    // sits inside this block, and a transport failure there means the client went
                    // away mid-poll, not that this torrent is unreadable. Swallowing it would log
                    // one warning per remaining torrent and hand the caller a short queue that
                    // still claims to be a healthy live snapshot, which is the failure this guard
                    // exists to stop. An error status from that request is already handled by the
                    // IsSuccessStatusCode check and does not reach here.
                    //
                    // BrokenCircuitException is excluded for the same reason. When the client's
                    // circuit breaker opens after the torrent list arrives, every files request
                    // that follows is rejected with it, and it does not derive from
                    // HttpRequestException.
                    try
                    {
                        List<Dictionary<string, JsonElement>> files = [];
                        using var filesResp = await HttpDiagnosticContext.SendQbittorrentAsync(httpClient, HttpMethod.Get, $"{baseUrl}/api/v2/torrents/files?hash={Uri.EscapeDataString(hash)}", DiagnosticHttpRoute.QbittorrentFiles, client, ct);
                        if (filesResp.IsSuccessStatusCode)
                        {
                            var filesJson = await filesResp.Content.ReadAsStringAsync(ct);
                            files = JsonSerializer.Deserialize<List<Dictionary<string, JsonElement>>>(filesJson) ?? [];
                        }

                        items.Add(QbittorrentResponseMapper.MapQueueItem(torrent, client, files));
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException && ex is not HttpRequestException && ex is not BrokenCircuitException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                    {
                        // Debug rather than Warning. A torrent whose fields the mapper cannot read
                        // does not heal, so this fires once per torrent on every poll for as long
                        // as the torrent sits in the client, and the operator has nothing to act
                        // on. TransmissionQueueFetchWorkflow logs the same condition at Debug for
                        // the same reason. The torrent's absence from the queue stays observable.
                        logger.LogDebug(
                            "Skipping unreadable qBittorrent torrent {TorrentHash} for client {ClientId}; the rest of the queue is unaffected. Failure={Failure}",
                            LogRedaction.SanitizeText(hash),
                            LogRedaction.SanitizeText(client.Id),
                            ExceptionLogDiagnostics.Describe(ex));
                        isComplete = false;
                    }
                }
            }
            catch (DownloadClientAdapterPollingException)
            {
                throw;
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogWarning("Error getting qBittorrent queue - client may be unreachable Failure={Failure}", ExceptionLogDiagnostics.Describe(ex));
                throw new DownloadClientAdapterPollingException("Error polling qBittorrent queue.", ex);
            }

            return new DownloadClientQueueSnapshot(FilterByIds(items, ids), isComplete);
        }

        private static List<QueueItem> FilterByIds(List<QueueItem> items, List<string> ids)
        {
            if (ids.Count == 0)
            {
                return items;
            }

            var idSet = ids.ToHashSet(StringComparer.OrdinalIgnoreCase);
            return [.. items.Where(item => !string.IsNullOrWhiteSpace(item.Id) && idSet.Contains(item.Id))];
        }
    }
}
