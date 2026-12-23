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

namespace Listenarr.Infrastructure.Images.Cache
{
    public partial class ImageCacheService
    {
        public string? GetCachedImageVersion(string? cachedImagePath)
        {
            if (!ImageCacheVersioning.TryGetCacheImageFullPath(
                    cachedImagePath,
                    _contentRootPath,
                    out var fullPath))
            {
                return null;
            }

            try
            {
                var normalizedPath = Path.GetFullPath(fullPath);
                string[] allowedRoots =
                [
                    Path.GetFullPath(_tempCachePath),
                    Path.GetFullPath(_libraryImagePath),
                    Path.GetFullPath(_authorImagePath),
                    Path.GetFullPath(_seriesImagePath),
                    Path.GetFullPath(_negativeCachePath)
                ];

                if (!allowedRoots.Any(root => IsPathWithinRoot(normalizedPath, root)))
                {
                    return null;
                }

                return ImageCacheVersioning.GetFileVersionToken(normalizedPath);
            }
            catch (Exception ex) when (ex is ArgumentException
                or NotSupportedException
                or PathTooLongException
                or System.Security.SecurityException)
            {
                return null;
            }
        }

        private static bool IsPathWithinRoot(string path, string root)
        {
            var rootPrefix = Path.TrimEndingDirectorySeparator(root)
                + Path.DirectorySeparatorChar;
            var comparison = OperatingSystem.IsWindows()
                ? StringComparison.OrdinalIgnoreCase
                : StringComparison.Ordinal;
            return path.StartsWith(rootPrefix, comparison);
        }
    }
}
