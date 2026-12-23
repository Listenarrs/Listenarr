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

using Listenarr.Application.Common;

namespace Listenarr.Api.Features.Metadata
{
    internal sealed class MetadataImageCacheWorkflow
    {
        private readonly IAudiobookRepository _audiobookRepository;
        private readonly IImageCacheService _imageCacheService;
        private readonly ILogger _logger;

        public MetadataImageCacheWorkflow(
            IAudiobookRepository audiobookRepository,
            IImageCacheService imageCacheService,
            ILogger logger)
        {
            _audiobookRepository = audiobookRepository;
            _imageCacheService = imageCacheService;
            _logger = logger;
        }

        public async Task<(string? Asin, string? CachedPath)> ProbeAuthorImageCacheAsync(string normalizedName, string region, string? hintedAsin)
        {
            var candidateAsins = new List<string>();

            if (!string.IsNullOrWhiteSpace(hintedAsin))
            {
                candidateAsins.Add(hintedAsin.Trim());
            }

            try
            {
                var cachedAuthor = await _audiobookRepository.GetCachedAuthorByNameAsync(normalizedName, region);
                if (!string.IsNullOrWhiteSpace(cachedAuthor?.AuthorAsin)
                    && !candidateAsins.Any(existing => string.Equals(existing, cachedAuthor.AuthorAsin, StringComparison.OrdinalIgnoreCase)))
                {
                    candidateAsins.Add(cachedAuthor.AuthorAsin);
                }

                var storedAuthorAsin = await _audiobookRepository.GetAuthorAsinByNameAsync(normalizedName);
                if (!string.IsNullOrWhiteSpace(storedAuthorAsin)
                    && !candidateAsins.Any(existing => string.Equals(existing, storedAuthorAsin, StringComparison.OrdinalIgnoreCase)))
                {
                    candidateAsins.Add(storedAuthorAsin);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning(ex, "Failed to probe DB for cached author ASIN: {Author}", normalizedName);
            }

            foreach (var candidateAsin in candidateAsins)
            {
                var cachedPath = await ResolveCachedAuthorImagePathAsync(candidateAsin);
                if (!string.IsNullOrWhiteSpace(cachedPath))
                {
                    return (candidateAsin, cachedPath);
                }
            }

            return (candidateAsins.FirstOrDefault(), null);
        }

        public Task<string?> ResolveCachedAuthorImagePathAsync(string? asin)
        {
            return ResolveCachedImagePathAsync(asin, temporaryAsin => _imageCacheService.MoveToAuthorLibraryStorageAsync(temporaryAsin));
        }

        public Task<string?> ResolveCachedSeriesImagePathAsync(string? asin)
        {
            return ResolveCachedImagePathAsync(asin, temporaryAsin => _imageCacheService.MoveToSeriesLibraryStorageAsync(temporaryAsin));
        }

        /// <summary>
        /// Downloads and caches an author image unless a fresh missing-image marker exists.
        /// Returns the cached relative path with a leading slash, or null when skipped or failed.
        /// </summary>
        public Task<string?> TryCacheAuthorImageAsync(string? asin, string? imageUrl, bool forceRefresh = false)
        {
            return TryCacheImageAsync(
                asin,
                imageUrl,
                forceRefresh,
                "author",
                (identifier, imageUrl, forceRefresh) =>
                    _imageCacheService.MoveToAuthorLibraryStorageAsync(identifier, imageUrl, forceRefresh));
        }

        /// <summary>
        /// Downloads and caches a series image unless a fresh missing-image marker exists.
        /// Returns the cached relative path with a leading slash, or null when skipped or failed.
        /// </summary>
        public Task<string?> TryCacheSeriesImageAsync(string? asin, string? imageUrl, bool forceRefresh = false)
        {
            return TryCacheImageAsync(
                asin,
                imageUrl,
                forceRefresh,
                "series",
                (identifier, imageUrl, forceRefresh) =>
                    _imageCacheService.MoveToSeriesLibraryStorageAsync(identifier, imageUrl, forceRefresh));
        }

        private async Task<string?> TryCacheImageAsync(
            string? identifier,
            string? imageUrl,
            bool forceRefresh,
            string kind,
            Func<string, string?, bool, Task<string?>> cacheImage)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                return null;
            }

            try
            {
                // ImageCacheService enforces fresh missing-image markers before downloading.
                var cachedPath = await cacheImage(identifier, imageUrl, forceRefresh);
                if (string.IsNullOrWhiteSpace(cachedPath))
                {
                    return null;
                }

                var publicPath = "/" + cachedPath.TrimStart('/');
                return _imageCacheService.AppendCacheVersion(publicPath, cachedPath);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning(ex, "Failed to cache {Kind} image for {Identifier}", kind, LogRedaction.SanitizeText(identifier));
                return null;
            }
        }

        private async Task<string?> ResolveCachedImagePathAsync(string? asin, Func<string, Task<string?>> promoteTemporaryImage)
        {
            if (string.IsNullOrWhiteSpace(asin)) return null;

            try
            {
                var diskPath = await _imageCacheService.GetCachedImagePathAsync(asin);
                if (string.IsNullOrWhiteSpace(diskPath))
                {
                    return null;
                }

                // Temporary images are deleted by the nightly cleanup. Promote them to their
                // permanent folder before handing the path to the client.
                if (ImageCachePathRules.IsTemporaryPath(diskPath))
                {
                    var promotedPath = await promoteTemporaryImage(asin);
                    if (!string.IsNullOrWhiteSpace(promotedPath))
                    {
                        diskPath = promotedPath;
                    }
                }

                var publicPath = "/" + diskPath.TrimStart('/');
                return _imageCacheService.AppendCacheVersion(publicPath, diskPath);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning(ex, "Failed to resolve cached image path for ASIN {Asin}", asin);
                return null;
            }
        }
    }
}
