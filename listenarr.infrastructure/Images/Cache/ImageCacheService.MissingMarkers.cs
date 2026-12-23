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
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Images.Cache
{
    public partial class ImageCacheService : IImageCacheService, IDisposable
    {
        private const string MissingMarkerExtension = ".missing";

        /// <summary>
        /// Returns true when an empty marker file for this identifier exists in the negative
        /// cache folder and is younger than <see cref="NegativeCacheDuration"/>. Marker age is
        /// read from the file's last write time so no extra database or index is needed.
        /// Expired markers are removed on read, and the daily cleanup job also removes markers
        /// that are never read again.
        /// </summary>
        public Task<bool> IsKnownMissingAsync(string identifier, string? region = null)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                return Task.FromResult(false);
            }

            try
            {
                var markerPath = GetMissingMarkerPath(identifier, region);
                if (!File.Exists(markerPath))
                {
                    return Task.FromResult(false);
                }

                var markerAge = DateTime.UtcNow - File.GetLastWriteTimeUtc(markerPath);
                if (markerAge < NegativeCacheDuration)
                {
                    return Task.FromResult(true);
                }

                if (FileSystemSafety.TryValidateMutationTarget(markerPath, [_negativeCachePath], out var safePath, out _))
                {
                    File.Delete(safePath);
                }

                return Task.FromResult(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogDebug(ex, "Failed to read negative image cache marker for {Identifier}", LogRedaction.SanitizeText(identifier));
                return Task.FromResult(false);
            }
        }

        /// <summary>
        /// Records a recent failed image lookup so requests for the same identifier return the
        /// placeholder without repeating provider lookups until the marker expires.
        /// </summary>
        public Task MarkMissingAsync(string identifier, string? region = null)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                return Task.CompletedTask;
            }

            try
            {
                Directory.CreateDirectory(_negativeCachePath);
                if (!TryGetSafeMarkerPath(identifier, "write", out var safePath, region))
                {
                    return Task.CompletedTask;
                }

                File.WriteAllBytes(safePath, Array.Empty<byte>());
                _logger.LogInformation(
                    "Recorded missing image for {Identifier}; provider lookups are skipped for {Hours} hours",
                    LogRedaction.SanitizeText(identifier),
                    NegativeCacheDuration.TotalHours);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning(ex, "Failed to record missing image for {Identifier}", LogRedaction.SanitizeText(identifier));
            }

            return Task.CompletedTask;
        }

        /// <summary>
        /// Removes the missing-image marker after a real image is cached or a cached image is deleted.
        /// </summary>
        public Task ClearMissingAsync(string identifier)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                return Task.CompletedTask;
            }

            try
            {
                if (!Directory.Exists(_negativeCachePath))
                {
                    return Task.CompletedTask;
                }

                var markerPaths = Directory.EnumerateFiles(
                        _negativeCachePath,
                        GetRegionalMarkerPrefix(identifier) + "*" + MissingMarkerExtension,
                        SearchOption.TopDirectoryOnly)
                    .Append(GetMissingMarkerPath(identifier));

                foreach (var markerPath in markerPaths)
                {
                    if (FileSystemSafety.TryValidateMutationTarget(markerPath, [_negativeCachePath], out var safePath, out _))
                    {
                        File.Delete(safePath);
                    }
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogDebug(ex, "Failed to clear negative image cache marker for {Identifier}", LogRedaction.SanitizeText(identifier));
            }

            return Task.CompletedTask;
        }

        /// <summary>
        /// Removes expired missing-image markers so markers for identifiers that are never
        /// requested again do not stay in the negative cache folder forever.
        /// </summary>
        public Task ClearExpiredMissingMarkersAsync()
        {
            try
            {
                if (!Directory.Exists(_negativeCachePath))
                {
                    return Task.CompletedTask;
                }

                var cutoff = DateTime.UtcNow - NegativeCacheDuration;
                var deleted = 0;

                foreach (var markerPath in Directory.EnumerateFiles(_negativeCachePath, "*" + MissingMarkerExtension, SearchOption.TopDirectoryOnly))
                {
                    try
                    {
                        if (File.GetLastWriteTimeUtc(markerPath) >= cutoff)
                        {
                            continue;
                        }

                        if (!FileSystemSafety.TryValidateMutationTarget(markerPath, [_negativeCachePath], out var safePath, out var reason))
                        {
                            _logger.LogWarning(
                                "Blocked negative image cache cleanup for {File}: {Reason}",
                                LogRedaction.SanitizeFilePath(markerPath),
                                LogRedaction.SanitizeText(reason));
                            continue;
                        }

                        File.Delete(safePath);
                        deleted++;
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                    {
                        _logger.LogWarning(ex, "Failed to delete expired negative image cache marker {File}", LogRedaction.SanitizeFilePath(markerPath));
                    }
                }

                if (deleted > 0)
                {
                    _logger.LogInformation("Removed {Count} expired negative image cache markers", deleted);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning(ex, "Failed to clean expired negative image cache markers");
            }

            return Task.CompletedTask;
        }

        private bool TryGetSafeMarkerPath(string identifier, string operation, out string safePath, string? region = null)
        {
            var markerPath = GetMissingMarkerPath(identifier, region);
            if (FileSystemSafety.TryValidateMutationTarget(markerPath, [_negativeCachePath], out safePath, out var reason))
            {
                return true;
            }

            _logger.LogWarning(
                "Blocked negative image cache {Operation} for {Identifier}: {Reason}",
                operation,
                LogRedaction.SanitizeText(identifier),
                LogRedaction.SanitizeText(reason));
            return false;
        }

        private string GetMissingMarkerPath(string identifier, string? region = null)
        {
            if (region != null)
            {
                var normalizedRegion = string.IsNullOrWhiteSpace(region) ? "us" : region.Trim().ToLowerInvariant();
                var regionHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(normalizedRegion)));
                return Path.Join(_negativeCachePath, GetRegionalMarkerPrefix(identifier) + regionHash + MissingMarkerExtension);
            }

            return _pathResolver.BuildFilePath(identifier, MissingMarkerExtension, _negativeCachePath);
        }

        private static string GetRegionalMarkerPrefix(string identifier)
        {
            // Fixed-size hashes keep arbitrary identifiers/regions out of filenames and glob patterns.
            var identifierHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(identifier)));
            return "provider-" + identifierHash + ".";
        }
    }
}
