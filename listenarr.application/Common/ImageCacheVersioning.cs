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

using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Listenarr.Application.Common
{
    /// <summary>
    /// Builds cache-busted image URLs for files in the mutable image cache.
    /// The version token comes from the cached file's last-write time and size,
    /// so each rewritten cover gets a new URL and bypasses an old browser entry.
    /// </summary>
    public static class ImageCacheVersioning
    {
        public const string QueryParameter = "v";

        public const string PrivateVersionedCacheControl = "private, max-age=604800";
        public const string PrivateRevalidateCacheControl = "private, no-cache";
        public const string PublicVersionedCacheControl = "public, max-age=604800";
        public const string PublicRevalidateCacheControl = "no-cache";
        public const string PlaceholderCacheControl = "public, max-age=300";

        private const string CacheImagesUrlPrefix = "/config/cache/images/";
        private const string CacheImagesRelativePrefix = "config/cache/images/";

        public static string GetApiCacheControl(bool hasVersionToken)
            => hasVersionToken ? PrivateVersionedCacheControl : PrivateRevalidateCacheControl;

        public static string GetPublicCacheControl(bool hasVersionToken)
            => hasVersionToken ? PublicVersionedCacheControl : PublicRevalidateCacheControl;

        public static string? GetFileVersionToken(string? fullPath)
        {
            if (string.IsNullOrWhiteSpace(fullPath))
            {
                return null;
            }

            try
            {
                var info = new FileInfo(fullPath);
                if (!info.Exists)
                {
                    return null;
                }

                var fileStamp = string.Create(
                    CultureInfo.InvariantCulture,
                    $"{info.LastWriteTimeUtc.Ticks:x}-{info.Length:x}");
                var hash = SHA256.HashData(Encoding.UTF8.GetBytes(fileStamp));
                return Convert.ToHexString(hash.AsSpan(0, 8)).ToLowerInvariant();
            }
            catch (Exception ex) when (ex is IOException
                or UnauthorizedAccessException
                or ArgumentException
                or NotSupportedException
                or System.Security.SecurityException)
            {
                return null;
            }
        }

        public static string AppendVersionToken(string url, string? versionToken)
        {
            if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(versionToken))
            {
                return url;
            }

            var fragmentIndex = url.IndexOf('#');
            var fragment = fragmentIndex >= 0 ? url[fragmentIndex..] : string.Empty;
            var withoutFragment = fragmentIndex >= 0 ? url[..fragmentIndex] : url;
            var queryIndex = withoutFragment.IndexOf('?');
            var path = queryIndex >= 0 ? withoutFragment[..queryIndex] : withoutFragment;
            var query = queryIndex >= 0 ? withoutFragment[(queryIndex + 1)..] : string.Empty;

            var parameters = query
                .Split('&', StringSplitOptions.RemoveEmptyEntries)
                .Where(part => !part.StartsWith($"{QueryParameter}=", StringComparison.OrdinalIgnoreCase))
                .ToList();
            parameters.Add($"{QueryParameter}={Uri.EscapeDataString(versionToken)}");

            return $"{path}?{string.Join("&", parameters)}{fragment}";
        }

        /// <summary>
        /// Resolves a public cached-image path (for example
        /// <c>/config/cache/images/library/id.jpg</c>) to a full path under the
        /// image cache root. Absolute URLs, other paths and traversal attempts
        /// return false.
        /// </summary>
        public static bool TryGetCacheImageFullPath(
            string? imagePath,
            string? contentRootPath,
            out string fullPath)
        {
            fullPath = string.Empty;
            if (string.IsNullOrWhiteSpace(imagePath) || string.IsNullOrWhiteSpace(contentRootPath))
            {
                return false;
            }

            var trimmed = imagePath.Trim();
            if (trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                || trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            var suffixIndex = trimmed.IndexOfAny(['?', '#']);
            if (suffixIndex >= 0)
            {
                trimmed = trimmed[..suffixIndex];
            }

            if (!trimmed.StartsWith(CacheImagesUrlPrefix, StringComparison.OrdinalIgnoreCase)
                && !trimmed.StartsWith(CacheImagesRelativePrefix, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            var segments = trimmed.TrimStart('/').Split('/', StringSplitOptions.RemoveEmptyEntries);
            if (segments.Length == 0 || segments.Any(segment => segment is "." or ".."))
            {
                return false;
            }

            var relative = string.Join(Path.DirectorySeparatorChar, segments);

            try
            {
                var contentRoot = Path.GetFullPath(contentRootPath);
                var candidate = Path.GetFullPath(Path.Join(contentRoot, relative));
                var cacheRoot = Path.Join(contentRoot, "config", "cache", "images");
                var cacheRootPrefix = Path.TrimEndingDirectorySeparator(cacheRoot)
                    + Path.DirectorySeparatorChar;
                var comparison = OperatingSystem.IsWindows()
                    ? StringComparison.OrdinalIgnoreCase
                    : StringComparison.Ordinal;

                if (!candidate.StartsWith(cacheRootPrefix, comparison))
                {
                    return false;
                }

                fullPath = candidate;
                return true;
            }
            catch (Exception ex) when (ex is ArgumentException
                or NotSupportedException
                or PathTooLongException
                or System.Security.SecurityException)
            {
                return false;
            }
        }
    }
}
