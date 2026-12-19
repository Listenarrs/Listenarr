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

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Downloads.Monitoring
{
    public partial class DownloadMonitorProcessor
    {
        private async Task OnDownloadFailed(
            Download download,
            DownloadClientConfiguration client,
            string errorMessage,
            CancellationToken cancellationToken)
        {
            using var scope = scopeFactory.CreateScope();
            var downloadClientGateway = scope.ServiceProvider.GetRequiredService<IDownloadClientGateway>();
            var audiobookRepository = scope.ServiceProvider.GetRequiredService<IAudiobookRepository>();
            var downloadHistoryService = scope.ServiceProvider.GetRequiredService<IDownloadHistoryService>();
            var configurationService = scope.ServiceProvider.GetRequiredService<IConfigurationService>();
            var settings = await configurationService.GetApplicationSettingsAsync();
            var downloadService = scope.ServiceProvider.GetRequiredService<IDownloadService>();

            // The client may echo a private tracker URL or another credential in its
            // error text. Persist a code-owned reason; keep the raw status only for the
            // existing retry classification below.
            var historyReason = string.Equals(client.Type, "nzbget", StringComparison.OrdinalIgnoreCase)
                ? NzbgetFailureMessageMapper.MapStatus(download.GetMetadataString("ClientFailureReason") ?? errorMessage)
                : "Download failed in client. Check the download client for details.";

            await downloadHistoryService.RecordDownloadFailedAsync(
                download.Id,
                download.DownloadClientId,
                download.Title ?? "Unknown",
                historyReason);

            if (!settings.FailedDownloadHandlingEnabled)
            {
                return;
            }

            // Block the release before the auto-search below, so the search that follows a
            // failure cannot pick the same broken release straight back up.
            //
            // Below the FailedDownloadHandlingEnabled gate rather than above it. An operator who
            // has turned failed-download handling off has said they want failures left alone, and
            // a blocklist entry is durable state with no expiry: writing one anyway would
            // accumulate permanent bans that the setting gives no hint exist.
            //
            // Only downloads the client accepted and then failed reach this method. A
            // release the client refused at submission never gets here, which is what keeps
            // a qBittorrent 409 out of the blocklist: that answer means the client already
            // holds the release, so blocking it would ban something the user is currently
            // downloading. The carve-out is structural rather than a condition to remember.
            await FailedDownloadBlocker.BlockAsync(
                scope.ServiceProvider.GetRequiredService<IBlocklistService>(),
                download,
                historyReason);

            var clientItemId = download.GetExternalId();
            // NZBGet history is part of failure diagnostics and final-path recovery.
            // Do not remove failed NZBGet history here; successful imports remove client
            // history through the post-import cleanup path.
            if (!string.IsNullOrWhiteSpace(clientItemId) &&
                ShouldRemoveFailedClientItem(client))
            {
                await downloadClientGateway.RemoveAsync(client, clientItemId, deleteFiles: false, cancellationToken);
            }

            if (settings.FailedDownloadAutoSearch && download.AudiobookId.HasValue)
            {
                if (ShouldSuppressFailedDownloadAutoSearch(client, download, errorMessage))
                {
                    logger.LogInformation(
                        "Skipping immediate auto-search for failed NZBGet download {DownloadId}; client failure requires user action or manual retry",
                        download.Id);
                    return;
                }

                try
                {
                    var audiobook = await audiobookRepository.GetByIdAsync(download.AudiobookId!.Value);
                    if (audiobook != null && audiobook.Monitored)
                    {
                        await downloadService.SearchAndDownloadAsync(download.AudiobookId.Value);
                    }
                }
                catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                {
                    logger.LogDebug("Failed to auto-search after failed download {DownloadId}. Failure={Failure}", download.Id, ExceptionLogDiagnostics.Describe(ex));
                }
            }
        }

        internal static bool ShouldRemoveFailedClientItem(DownloadClientConfiguration client)
        {
            return !string.Equals(client.Type, "nzbget", StringComparison.OrdinalIgnoreCase);
        }

        internal static bool ShouldSuppressFailedDownloadAutoSearch(
            DownloadClientConfiguration client,
            Download download,
            string errorMessage)
        {
            if (!string.Equals(client.Type, "nzbget", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            var clientFailureReason = download.GetMetadataString("ClientFailureReason") ?? errorMessage;
            return NzbgetFailureMessageMapper.IsMoveOrPostProcessingFailure(clientFailureReason);
        }
    }
}
