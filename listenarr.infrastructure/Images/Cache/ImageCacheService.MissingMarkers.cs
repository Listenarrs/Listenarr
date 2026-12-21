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

namespace Listenarr.Infrastructure.Images.Cache
{
    public partial class ImageCacheService : IImageCacheService, IDisposable
    {
        private const string MissingMarkerExtension = ".missing";

        /// <summary>
        /// Returns true when an empty marker file for this identifier exists in the negative
        /// cache folder and is younger than <see cref="NegativeCacheDuration"/>. Marker age is
        /// read from the file's last write time so no extra database or index is needed.
        /// Expired markers are removed on read so the folder does not grow without bound.
        /// </summary>
        public Task<bool> IsKnownMissingAsync(string identifier)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                return Task.FromResult(false);
            }

            try
            {
                var markerPath = GetMissingMarkerPath(identifier);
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
        public Task MarkMissingAsync(string identifier)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                return Task.CompletedTask;
            }

            try
            {
                Directory.CreateDirectory(_negativeCachePath);
                if (!TryGetSafeMarkerPath(identifier, "write", out var safePath))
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
        /// Removes the missing-image marker after a real image has been cached for the identifier.
        /// </summary>
        public Task ClearMissingAsync(string identifier)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                return Task.CompletedTask;
            }

            try
            {
                if (!File.Exists(GetMissingMarkerPath(identifier)))
                {
                    return Task.CompletedTask;
                }

                if (TryGetSafeMarkerPath(identifier, "delete", out var safePath))
                {
                    File.Delete(safePath);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogDebug(ex, "Failed to clear negative image cache marker for {Identifier}", LogRedaction.SanitizeText(identifier));
            }

            return Task.CompletedTask;
        }

        private bool TryGetSafeMarkerPath(string identifier, string operation, out string safePath)
        {
            var markerPath = GetMissingMarkerPath(identifier);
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

        private string GetMissingMarkerPath(string identifier)
        {
            return _pathResolver.BuildFilePath(identifier, MissingMarkerExtension, _negativeCachePath);
        }
    }
}
