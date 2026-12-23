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

namespace Listenarr.Application.Common
{
    public static class ImageCacheServiceVersionExtensions
    {
        /// <summary>
        /// Appends the current cache-file version to a cached image path or URL.
        /// Other URLs are returned unchanged.
        /// </summary>
        public static string? AppendCacheVersion(this IImageCacheService imageCacheService, string? imageUrl)
        {
            if (string.IsNullOrWhiteSpace(imageUrl))
            {
                return imageUrl;
            }

            var version = imageCacheService.GetCachedImageVersion(imageUrl);
            return ImageCacheVersioning.AppendVersionToken(imageUrl, version);
        }

        /// <summary>
        /// Appends the version of <paramref name="cachedImagePath"/> to an image URL.
        /// </summary>
        public static string AppendCacheVersion(
            this IImageCacheService imageCacheService,
            string imageUrl,
            string? cachedImagePath)
        {
            var version = imageCacheService.GetCachedImageVersion(cachedImagePath);
            return ImageCacheVersioning.AppendVersionToken(imageUrl, version);
        }
    }
}
