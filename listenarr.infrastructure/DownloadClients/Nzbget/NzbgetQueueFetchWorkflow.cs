/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Net;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Nzbget
{
    internal sealed class NzbgetQueueFetchWorkflow(
        NzbgetXmlRpcClient xmlRpcClient,
        NzbgetHistoryEnrichmentWorkflow historyEnrichmentWorkflow,
        ILogger<NzbgetAdapter> logger)
    {
        private const string IncompleteSnapshotMessage = "Incomplete NZBGet queue snapshot.";

        public async Task<List<QueueItem>> GetQueueAsync(DownloadClientConfiguration client, List<string> ids, CancellationToken ct = default, bool ignoreCategory = false)
        {
            var items = new List<QueueItem>();
            if (client == null) return items;

            // Tracked lookups for orphan cleanup ignore the category, so a tracked job
            // stays visible after its category changes. Display and discovery keep it.
            var isFullPoll = ids.Count == 0 || ignoreCategory;
            var configuredCategory = ignoreCategory ? null : DownloadClientCategoryFilter.GetConfiguredCategory(client);
            var activeIdentities = new List<NzbgetHistoryEnrichmentWorkflow.ActiveHistoryIdentity>();

            try
            {
                var listResult = await xmlRpcClient.CallAsync(
                    new NzbgetXmlRpcRequest
                    {
                        Client = client,
                        MethodName = "listgroups",
                        Parameters = [0]
                    },
                    ct);
                var arrayData = listResult.Element("array")?.Element("data");

                if (arrayData == null)
                {
                    var message = $"NZBGet returned an invalid queue response for client {LogRedaction.SanitizeText(client.Name ?? client.Id)}.";
                    logger.LogWarning("NZBGet returned an invalid queue response for client {ClientName}", LogRedaction.SanitizeText(client.Name ?? client.Id));
                    throw new DownloadClientAdapterPollingException(message);
                }

                foreach (var structElement in NzbgetHistoryReader.ReadStructs(listResult, ct, isFullPoll))
                {
                    try
                    {
                        if (isFullPoll)
                        {
                            var canonicalId = NzbgetHistoryReader.ReadIdentifier(structElement, "NZBID");
                            var groupId = NzbgetHistoryReader.ReadIdentifier(structElement, "GroupID");
                            var lastId = NzbgetHistoryReader.ReadIdentifier(structElement, "LastID");
                            var aliases = new[] { canonicalId, groupId, lastId }.Where(id => !string.IsNullOrWhiteSpace(id)).ToHashSet(StringComparer.OrdinalIgnoreCase);
                            if (aliases.Count == 0) throw new DownloadClientAdapterPollingException(IncompleteSnapshotMessage);
                            if (ignoreCategory)
                            {
                                foreach (var id in ids.Where(aliases.Contains))
                                {
                                    items.Add(new QueueItem { Id = id, Title = structElement.Elements("member").FirstOrDefault(member => member.Element("name")?.Value == "NZBName")?.Element("value")?.Element("string")?.Value ?? string.Empty, Status = "unknown", CanPause = false, CanRemove = false, DownloadClientId = client.Id, DownloadClient = client.Name, DownloadClientType = "nzbget" });
                                }
                                continue;
                            }
                        }

                        if (structElement != null)
                        {
                            var groupCategory = structElement.Elements("member")
                                .FirstOrDefault(m => string.Equals(m.Element("name")?.Value, "Category", StringComparison.Ordinal))?
                                .Element("value")?.Elements().FirstOrDefault()?.Value ?? string.Empty;

                            if (!DownloadClientCategoryFilter.Matches(configuredCategory, groupCategory))
                            {
                                continue;
                            }

                            var queueItem = NzbgetResponseMapper.MapGroup(client, structElement);
                            items.Add(queueItem);
                            activeIdentities.Add(
                                historyEnrichmentWorkflow.ParseActiveIdentity(
                                    structElement,
                                    queueItem.Id,
                                    queueItem.Title));
                        }
                    }
                    catch (Exception ex) when (ex is not DownloadClientAdapterPollingException && ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                    {
                        // A full poll drives orphan cleanup, so an entry we cannot read
                        // must fail the snapshot instead of silently dropping out of it.
                        if (isFullPoll)
                        {
                            throw new DownloadClientAdapterPollingException(IncompleteSnapshotMessage, ex);
                        }

                        logger.LogDebug("Failed to map NZBGet queue item (non-fatal) Failure={Failure}", ExceptionLogDiagnostics.Describe(ex));
                    }
                }
            }
            catch (DownloadClientAdapterPollingException)
            {
                throw;
            }
            catch (HttpRequestException httpEx) when (httpEx.StatusCode == HttpStatusCode.Unauthorized || httpEx.StatusCode == HttpStatusCode.Forbidden)
            {
                logger.LogWarning("NZBGet authentication failed for client {ClientName} — check username/password", LogRedaction.SanitizeText(client.Name ?? client.Id));
                throw new DownloadClientAdapterPollingException("NZBGet authentication failed.", httpEx);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogWarning("Failed to retrieve NZBGet queue for client {ClientName} Failure={Failure}", LogRedaction.SanitizeText(client.Name ?? client.Id), ExceptionLogDiagnostics.Describe(ex));
                throw new DownloadClientAdapterPollingException("Error polling NZBGet queue.", ex);
            }

            if (ignoreCategory)
            {
                var observed = items.Select(item => item.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
                var missing = ids.Where(id => !observed.Contains(id)).ToHashSet(StringComparer.OrdinalIgnoreCase);
                if (missing.Count > 0)
                {
                    items.AddRange(await NzbgetTrackedPresence.ReadAsync(historyEnrichmentWorkflow, client, missing, logger, ct));
                }
                return items;
            }
            await ApplyGlobalDownloadRateFallbackAsync(client, items, ct);
            await historyEnrichmentWorkflow.EnrichQueueAsync(
                client,
                configuredCategory,
                activeIdentities,
                items,
                ct,
                monitoredIds: ids);
            return NzbgetQueueFilter.FilterByIds(items, ids, activeIdentities);
        }

        private async Task ApplyGlobalDownloadRateFallbackAsync(
            DownloadClientConfiguration client,
            List<QueueItem> items,
            CancellationToken ct)
        {
            var candidates = items
                .Where(item => item.Eta == null &&
                    item.DownloadSpeed <= 0 &&
                    string.Equals(item.Status, "downloading", StringComparison.OrdinalIgnoreCase) &&
                    item.Size > item.Downloaded)
                .ToList();
            if (candidates.Count != 1)
            {
                return;
            }

            var downloadRate = await TryGetGlobalDownloadRateAsync(client, ct);
            if (!downloadRate.HasValue || downloadRate.Value <= 0)
            {
                return;
            }

            var item = candidates[0];
            var remainingBytes = Math.Max(0, item.Size - item.Downloaded);
            item.DownloadSpeed = downloadRate.Value;
            item.Eta = CalculateEtaSeconds(remainingBytes, downloadRate.Value);
        }

        private async Task<long?> TryGetGlobalDownloadRateAsync(
            DownloadClientConfiguration client,
            CancellationToken ct)
        {
            try
            {
                var statusResult = await xmlRpcClient.CallAsync(
                    new NzbgetXmlRpcRequest
                    {
                        Client = client,
                        MethodName = "status"
                    },
                    ct);
                return NzbgetResponseMapper.MapStatusDownloadRate(statusResult);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogDebug(
                    "Unable to retrieve NZBGet global download rate for ETA fallback for client {ClientName}. Failure={Failure}",
                    LogRedaction.SanitizeText(client.Name ?? client.Id),
                    ExceptionLogDiagnostics.Describe(ex));
                return null;
            }
        }

        private static int? CalculateEtaSeconds(long remainingBytes, long downloadRate)
        {
            if (remainingBytes <= 0 || downloadRate <= 0)
            {
                return null;
            }

            var etaSeconds = (long)Math.Ceiling(remainingBytes / (double)downloadRate);
            return etaSeconds > int.MaxValue ? int.MaxValue : (int)etaSeconds;
        }
    }
}
