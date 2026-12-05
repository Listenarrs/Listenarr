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

namespace Listenarr.Infrastructure.HostedServices.Search
{
    internal sealed class AutomaticSearchDownloadClientSelector(
        IServiceScopeFactory serviceScopeFactory,
        ILogger logger)
    {
        public async Task<string> GetAppropriateDownloadClientAsync(SearchResult searchResult, bool isTorrent)
        {
            using var scope = serviceScopeFactory.CreateScope();

            if (searchResult.DownloadType?.Equals(DirectDownloadMetadataKeys.ClientId, StringComparison.OrdinalIgnoreCase) == true)
            {
                logger.LogInformation("DDL download detected, using internal DDL client");
                return DirectDownloadMetadataKeys.ClientId;
            }

            return await scope.ServiceProvider.GetRequiredService<DownloadClientSelector>()
                .GetAppropriateDownloadClientAsync(isTorrent) ?? string.Empty;
        }
    }
}
