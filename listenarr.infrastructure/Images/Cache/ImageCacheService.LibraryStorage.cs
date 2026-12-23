/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Images.Cache
{
    public partial class ImageCacheService : IImageCacheService, IDisposable
    {
        /// <summary>
        /// Moves an image from temp cache to permanent library storage.
        /// </summary>
        public async Task<string?> MoveToLibraryStorageAsync(string identifier, string? imageUrl = null, bool honorMissingMarker = true)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                _logger.LogWarning("Cannot move image: identifier is empty");
                return null;
            }

            string? destinationPath = null;
            try
            {
                using var _ = await _promotionLocks.LockAsync(identifier);

                // Check if already in library storage
                var libraryPath = GetImagePath(identifier, _libraryImagePath);
                if (File.Exists(libraryPath))
                {
                    _logger.LogInformation("Image already in library storage: {Identifier}", LogRedaction.SanitizeText(identifier));
                    await ClearMissingAsync(identifier);
                    return GetRelativePath(libraryPath);
                }

                // Find the temp cached file
                var tempPath = GetImagePath(identifier, _tempCachePath);
                if (!File.Exists(tempPath))
                {
                    _logger.LogWarning("Temp cached image not found for {Identifier}", LogRedaction.SanitizeText(identifier));
                    // If imageUrl provided, attempt to download to temp cache using the identifier
                    if (!string.IsNullOrWhiteSpace(imageUrl))
                    {
                        _logger.LogInformation("Attempting to download image for {Identifier} from provided URL", LogRedaction.SanitizeText(identifier));
                        var cached = await DownloadAndCacheImageAsync(imageUrl, identifier, honorMissingMarker);
                        if (string.IsNullOrWhiteSpace(cached))
                        {
                            _logger.LogWarning("Download to temp cache failed for {Identifier}", LogRedaction.SanitizeText(identifier));
                            return null;
                        }

                        // Recompute tempPath after download
                        tempPath = GetImagePath(identifier, _tempCachePath);
                        if (!File.Exists(tempPath))
                        {
                            // The image already existed outside temp storage (for example in library storage).
                            return cached;
                        }
                    }
                    else
                    {
                        return null;
                    }
                }

                // Move to library storage, keeping the source file extension (covers are not always JPEG).
                var resolvedDestinationPath = GetImagePathMatchingExtension(identifier, libraryPath, tempPath, _libraryImagePath);
                Directory.CreateDirectory(_libraryImagePath);
                if (!TryValidateCacheMove(tempPath, _tempCachePath, resolvedDestinationPath, _libraryImagePath, identifier, out tempPath, out resolvedDestinationPath))
                {
                    return null;
                }

                destinationPath = resolvedDestinationPath;
                await WaitBeforePromotionMoveAsync(identifier);
                File.Move(tempPath, destinationPath, overwrite: true);
                await ClearMissingAsync(identifier);

                _logger.LogInformation("Image moved to library storage: {Identifier}", LogRedaction.SanitizeText(identifier));
                return GetRelativePath(destinationPath);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                var existingPath = TryGetExistingPromotedPath(destinationPath, _libraryImagePath);
                if (!string.IsNullOrWhiteSpace(existingPath))
                {
                    await ClearMissingAsync(identifier);
                    _logger.LogInformation("Image promotion completed concurrently for {Identifier}", LogRedaction.SanitizeText(identifier));
                    return existingPath;
                }

                _logger.LogError(ex, "Failed to move image to library storage for {Identifier}", LogRedaction.SanitizeText(identifier));
                return null;
            }
        }

        /// <summary>
        /// Moves an image from temp cache to permanent authors storage
        /// </summary>
        public async Task<string?> MoveToAuthorLibraryStorageAsync(string identifier, string? imageUrl = null, bool forceRefresh = false, bool honorMissingMarker = true)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                _logger.LogWarning("Cannot move author image: identifier is empty");
                return null;
            }

            string? destinationPath = null;
            try
            {
                using var _ = await _promotionLocks.LockAsync(identifier);

                var authorPath = GetImagePath(identifier, _authorImagePath);
                var tempPath = GetImagePath(identifier, _tempCachePath);

                if (forceRefresh && !string.IsNullOrWhiteSpace(imageUrl))
                {
                    var refresh = await TryForceRefreshImageAsync(
                        identifier,
                        imageUrl,
                        authorPath,
                        tempPath,
                        _authorImagePath);
                    if (!string.IsNullOrWhiteSpace(refresh.RestoredPath))
                    {
                        return refresh.RestoredPath;
                    }

                    if (!refresh.RefreshedTempAvailable)
                    {
                        return null;
                    }

                    tempPath = GetImagePath(identifier, _tempCachePath);
                }

                // Check if already in author storage
                if (File.Exists(authorPath))
                {
                    _logger.LogInformation("Author image already in author storage: {Identifier}", LogRedaction.SanitizeText(identifier));
                    await ClearMissingAsync(identifier);
                    return GetRelativePath(authorPath);
                }

                // Find the temp cached file
                if (!File.Exists(tempPath))
                {
                    _logger.LogWarning("Temp cached author image not found for {Identifier}", LogRedaction.SanitizeText(identifier));
                    // If imageUrl provided, attempt to download to temp cache using the identifier
                    if (!string.IsNullOrWhiteSpace(imageUrl))
                    {
                        _logger.LogInformation("Attempting to download author image for {Identifier} from provided URL", LogRedaction.SanitizeText(identifier));
                        var cached = await DownloadAndCacheImageAsync(imageUrl, identifier, honorMissingMarker);
                        if (string.IsNullOrWhiteSpace(cached))
                        {
                            _logger.LogWarning("Download to temp cache failed for {Identifier}", LogRedaction.SanitizeText(identifier));
                            return null;
                        }

                        // Recompute tempPath after download
                        tempPath = GetImagePath(identifier, _tempCachePath);
                        if (!File.Exists(tempPath))
                        {
                            // The image already existed outside temp storage (for example in library storage).
                            return cached;
                        }
                    }
                    else
                    {
                        return null;
                    }
                }

                // Move to author storage, keeping the source file extension.
                var resolvedDestinationPath = GetImagePathMatchingExtension(identifier, authorPath, tempPath, _authorImagePath);
                Directory.CreateDirectory(_authorImagePath);
                if (!TryValidateCacheMove(tempPath, _tempCachePath, resolvedDestinationPath, _authorImagePath, identifier, out tempPath, out resolvedDestinationPath))
                {
                    return null;
                }

                destinationPath = resolvedDestinationPath;
                await WaitBeforePromotionMoveAsync(identifier);
                File.Move(tempPath, destinationPath, overwrite: true);
                await ClearMissingAsync(identifier);

                _logger.LogInformation("Author image moved to author storage: {Identifier}", LogRedaction.SanitizeText(identifier));
                return GetRelativePath(destinationPath);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                var existingPath = TryGetExistingPromotedPath(destinationPath, _authorImagePath);
                if (!string.IsNullOrWhiteSpace(existingPath))
                {
                    await ClearMissingAsync(identifier);
                    _logger.LogInformation("Author image promotion completed concurrently for {Identifier}", LogRedaction.SanitizeText(identifier));
                    return existingPath;
                }

                _logger.LogError(ex, "Failed to move author image to author storage for {Identifier}", LogRedaction.SanitizeText(identifier));
                return null;
            }
        }

        public async Task<string?> MoveToSeriesLibraryStorageAsync(string identifier, string? imageUrl = null, bool forceRefresh = false, bool honorMissingMarker = true)
        {
            if (string.IsNullOrWhiteSpace(identifier))
            {
                _logger.LogWarning("Cannot move series image: identifier is empty");
                return null;
            }

            string? destinationPath = null;
            try
            {
                using var _ = await _promotionLocks.LockAsync(identifier);

                var seriesPath = GetImagePath(identifier, _seriesImagePath);
                var tempPath = GetImagePath(identifier, _tempCachePath);

                if (forceRefresh && !string.IsNullOrWhiteSpace(imageUrl))
                {
                    var refresh = await TryForceRefreshImageAsync(
                        identifier,
                        imageUrl,
                        seriesPath,
                        tempPath,
                        _seriesImagePath);
                    if (!string.IsNullOrWhiteSpace(refresh.RestoredPath))
                    {
                        return refresh.RestoredPath;
                    }

                    if (!refresh.RefreshedTempAvailable)
                    {
                        return null;
                    }

                    tempPath = GetImagePath(identifier, _tempCachePath);
                }

                if (File.Exists(seriesPath))
                {
                    _logger.LogInformation("Series image already in series storage: {Identifier}", LogRedaction.SanitizeText(identifier));
                    await ClearMissingAsync(identifier);
                    return GetRelativePath(seriesPath);
                }

                if (!File.Exists(tempPath))
                {
                    _logger.LogWarning("Temp cached series image not found for {Identifier}", LogRedaction.SanitizeText(identifier));
                    if (!string.IsNullOrWhiteSpace(imageUrl))
                    {
                        _logger.LogInformation("Attempting to download series image for {Identifier} from provided URL", LogRedaction.SanitizeText(identifier));
                        var cached = await DownloadAndCacheImageAsync(imageUrl, identifier, honorMissingMarker);
                        if (string.IsNullOrWhiteSpace(cached))
                        {
                            _logger.LogWarning("Download to temp cache failed for series {Identifier}", LogRedaction.SanitizeText(identifier));
                            return null;
                        }

                        tempPath = GetImagePath(identifier, _tempCachePath);
                        if (!File.Exists(tempPath))
                        {
                            // The image already existed outside temp storage (for example in library storage).
                            return cached;
                        }
                    }
                    else
                    {
                        return null;
                    }
                }

                var resolvedDestinationPath = GetImagePathMatchingExtension(identifier, seriesPath, tempPath, _seriesImagePath);
                Directory.CreateDirectory(_seriesImagePath);
                if (!TryValidateCacheMove(tempPath, _tempCachePath, resolvedDestinationPath, _seriesImagePath, identifier, out tempPath, out resolvedDestinationPath))
                {
                    return null;
                }

                destinationPath = resolvedDestinationPath;
                await WaitBeforePromotionMoveAsync(identifier);
                File.Move(tempPath, destinationPath, overwrite: true);
                await ClearMissingAsync(identifier);

                _logger.LogInformation("Series image moved to series storage: {Identifier}", LogRedaction.SanitizeText(identifier));
                return GetRelativePath(destinationPath);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                var existingPath = TryGetExistingPromotedPath(destinationPath, _seriesImagePath);
                if (!string.IsNullOrWhiteSpace(existingPath))
                {
                    await ClearMissingAsync(identifier);
                    _logger.LogInformation("Series image promotion completed concurrently for {Identifier}", LogRedaction.SanitizeText(identifier));
                    return existingPath;
                }

                _logger.LogError(ex, "Failed to move series image to series storage for {Identifier}", LogRedaction.SanitizeText(identifier));
                return null;
            }
        }

        /// <summary>
        /// Gets the cached image path if it exists
        /// </summary>
        public Task<string?> GetCachedImagePathAsync(string identifier)
        {
            if (string.IsNullOrWhiteSpace(identifier))
                return Task.FromResult<string?>(null);

            // Special-case for built-in unavailable cover asset
            if (string.Equals(identifier, "cover-unavailable", StringComparison.OrdinalIgnoreCase))
            {
                var staticPath = Path.Join(_contentRootPath, "wwwroot", "images", "cover-unavailable.svg");
                if (File.Exists(staticPath))
                    return Task.FromResult<string?>(GetRelativePath(staticPath));
            }


            // Check library storage first
            var libraryPath = _storageLookup.FindLibraryPath(identifier);
            if (!string.IsNullOrEmpty(libraryPath))
                return Task.FromResult<string?>(GetRelativePath(libraryPath));

            // Check authors storage next
            var authorPath = _storageLookup.FindAuthorPath(identifier);
            if (!string.IsNullOrEmpty(authorPath))
                return Task.FromResult<string?>(GetRelativePath(authorPath));

            var seriesPath = _storageLookup.FindSeriesPath(identifier);
            if (!string.IsNullOrEmpty(seriesPath))
                return Task.FromResult<string?>(GetRelativePath(seriesPath));

            // Check temp cache and prefer non-placeholder images
            var tempBest = _storageLookup.FindTempPath(identifier);
            if (!string.IsNullOrEmpty(tempBest))
                return Task.FromResult<string?>(GetRelativePath(tempBest));

            return Task.FromResult<string?>(null);
        }

        /// <summary>
        /// Clears all temporary cached images
        /// </summary>
        public Task ClearTempCacheAsync()
        {
            try
            {
                _logger.LogInformation("Clearing temp image cache");

                if (Directory.Exists(_tempCachePath))
                {
                    var files = Directory.GetFiles(_tempCachePath);
                    foreach (var file in files)
                    {
                        try
                        {
                            if (!FileSystemSafety.TryValidateMutationTarget(file, [_tempCachePath], out var safeFile, out var reason))
                            {
                                _logger.LogWarning("Blocked temp cache delete for {File}: {Reason}", LogRedaction.SanitizeFilePath(file), LogRedaction.SanitizeText(reason));
                                continue;
                            }

                            File.Delete(safeFile);
                        }
                        catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                        {
                            _logger.LogWarning(ex, "Failed to delete cached file: {File}", file);
                        }
                    }
                    _logger.LogInformation("Temp cache cleared: {Count} files deleted", files.Length);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError(ex, "Failed to clear temp cache");
            }

            return Task.CompletedTask;
        }

        private async Task<(string? RestoredPath, bool RefreshedTempAvailable)> TryForceRefreshImageAsync(
            string identifier,
            string imageUrl,
            string destinationPath,
            string tempPath,
            string destinationRoot)
        {
            // An explicit refresh must bypass a fresh negative-cache marker.
            var restored = await ImageCacheRefreshWorkflow.RefreshWithBackupAsync(
                destinationPath,
                tempPath,
                destinationRoot,
                _tempCachePath,
                () => DownloadAndCacheImageAsync(imageUrl, identifier, honorMissingMarker: false),
                GetRelativePath);

            if (!string.IsNullOrWhiteSpace(restored))
            {
                await ClearMissingAsync(identifier);
                return (restored, false);
            }

            // RefreshWithBackupAsync returns null after a successful download (which writes a
            // temp file, possibly with another extension) or after a failed download when no
            // previous image existed. Only continue when a refreshed temp image is on disk.
            return (null, File.Exists(GetImagePath(identifier, _tempCachePath)));
        }

        private async Task WaitBeforePromotionMoveAsync(string identifier)
        {
            if (BeforePromotionMoveAsync is not null)
            {
                await BeforePromotionMoveAsync(identifier);
            }
        }

        private string? TryGetExistingPromotedPath(string? destinationPath, string destinationRoot)
        {
            if (string.IsNullOrWhiteSpace(destinationPath))
            {
                return null;
            }

            if (!FileSystemSafety.TryValidateMutationTarget(destinationPath, [destinationRoot], out var safeDestinationPath, out var reason))
            {
                _logger.LogWarning("Blocked promoted image lookup for {Path}: {Reason}", LogRedaction.SanitizeFilePath(destinationPath), LogRedaction.SanitizeText(reason));
                return null;
            }

            return File.Exists(safeDestinationPath) ? GetRelativePath(safeDestinationPath) : null;
        }

        private string GetImagePath(string identifier, string basePath)
        {
            return _pathResolver.GetImagePath(identifier, basePath);
        }

        private string GetRelativePath(string fullPath)
        {
            return _pathResolver.GetRelativePath(fullPath);
        }

        private string GetImagePathMatchingExtension(string identifier, string defaultDestinationPath, string sourcePath, string destinationRoot)
        {
            var sourceExtension = Path.GetExtension(sourcePath);
            if (string.IsNullOrWhiteSpace(sourceExtension) ||
                string.Equals(Path.GetExtension(defaultDestinationPath), sourceExtension, StringComparison.OrdinalIgnoreCase))
            {
                return defaultDestinationPath;
            }

            return _pathResolver.BuildFilePath(identifier, sourceExtension, destinationRoot);
        }

        private bool TryValidateCacheMove(
            string sourcePath,
            string sourceRoot,
            string destinationPath,
            string destinationRoot,
            string identifier,
            out string safeSourcePath,
            out string safeDestinationPath)
        {
            safeSourcePath = sourcePath;
            safeDestinationPath = destinationPath;

            if (!FileSystemSafety.TryValidateMutationTarget(sourcePath, [sourceRoot], out safeSourcePath, out var sourceReason))
            {
                _logger.LogWarning("Blocked cached image move for {Identifier}: source invalid: {Reason}", LogRedaction.SanitizeText(identifier), LogRedaction.SanitizeText(sourceReason));
                return false;
            }

            if (!FileSystemSafety.TryValidateMutationTarget(destinationPath, [destinationRoot], out safeDestinationPath, out var destinationReason))
            {
                _logger.LogWarning("Blocked cached image move for {Identifier}: destination invalid: {Reason}", LogRedaction.SanitizeText(identifier), LogRedaction.SanitizeText(destinationReason));
                return false;
            }

            return true;
        }

        public void Dispose()
        {
            try
            {
                _httpClient.Dispose();
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning(ex, "Failed disposing HttpClient in ImageCacheService");
            }
        }
    }
}
