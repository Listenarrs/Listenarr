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

using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Downloads.Submission
{
    public class DownloadClientSelector(
        IConfigurationService configurationService,
        IDownloadClientCatalog catalog,
        ILogger<DownloadClientSelector> logger)
    {
        public async Task<string?> GetAppropriateDownloadClientAsync(bool isTorrent)
        {
            var clients = await configurationService.GetDownloadClientConfigurationsAsync();
            var protocol = isTorrent ? DownloadProtocol.Torrent : DownloadProtocol.Usenet;
            var selected = catalog.Select(clients, protocol);
            logger.LogInformation("Selected {Protocol} client: {ClientName} ({ClientType})",
                protocol, selected?.Name, selected?.Type);
            return selected?.Id;
        }
    }
}
