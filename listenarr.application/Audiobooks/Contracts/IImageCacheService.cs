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

namespace Listenarr.Application.Audiobooks.Contracts
{
    public interface IImageCacheService
    {
        Task<string?> DownloadAndCacheImageAsync(string imageUrl, string identifier, bool honorMissingMarker = true);
        Task<string?> MoveToLibraryStorageAsync(string identifier, string? imageUrl = null, bool honorMissingMarker = true);
        Task<string?> MoveToAuthorLibraryStorageAsync(string identifier, string? imageUrl = null, bool forceRefresh = false, bool honorMissingMarker = true);
        Task<string?> MoveToSeriesLibraryStorageAsync(string identifier, string? imageUrl = null, bool forceRefresh = false, bool honorMissingMarker = true);
        Task<string?> GetCachedImagePathAsync(string identifier);
        /// <summary>
        /// Returns true when a recent failed image lookup for the identifier is recorded on disk.
        /// </summary>
        Task<bool> IsKnownMissingAsync(string identifier);
        /// <summary>
        /// Records that no image could be found for the identifier so repeated requests skip
        /// provider lookups until the marker expires.
        /// </summary>
        Task MarkMissingAsync(string identifier);
        /// <summary>
        /// Removes a missing-image marker after a real image is cached or a cached image is deleted.
        /// </summary>
        Task ClearMissingAsync(string identifier);
        Task ClearTempCacheAsync();
        /// <summary>
        /// Removes expired missing-image markers from the negative cache folder.
        /// </summary>
        Task ClearExpiredMissingMarkersAsync();
    }
}
