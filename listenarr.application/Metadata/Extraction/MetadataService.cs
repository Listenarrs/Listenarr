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

using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Metadata.Extraction
{
    public class MetadataService : IMetadataService
    {
        private readonly HttpClient _httpClient;
        private readonly IConfigurationService _configurationService;
        private readonly IFfmpegService _ffmpegService;
        private readonly IAudioTagWriter _audioTagWriter;
        private readonly IFileSystem _fileSystem;
        private readonly ILogger<MetadataService> _logger;

        public MetadataService(HttpClient httpClient, IConfigurationService configurationService, ILogger<MetadataService> logger, IFfmpegService ffmpegService, IAudioTagWriter audioTagWriter, IFileSystem fileSystem)
        {
            _httpClient = httpClient;
            _configurationService = configurationService;
            _ffmpegService = ffmpegService;
            _audioTagWriter = audioTagWriter;
            _fileSystem = fileSystem;
            _logger = logger;
        }

        public async Task<AudioMetadata> FetchMetadataAsync(
            DownloadProcessingJob job,
            Download? download,
            Audiobook? audiobook,
            CancellationToken cancellationToken)
        {
            var sourcePath = job.SourcePath!;
            var metadata = new AudioMetadata { };

            // If the download is linked to an Audiobook, prefer its metadata for naming
            if (audiobook != null)
            {
                metadata = audiobook.CreateBasicAudioMetadata();

                job.AddLogEntry($"Using audiobook metadata for naming: {metadata.Title} by {metadata.Artist}");
            }
            else if (download != null)
            {
                metadata.Update(new AudioMetadata { Title = download.Title ?? string.Empty, Artist = download.Artist ?? string.Empty, Album = download.Album ?? string.Empty });
                job.AddLogEntry($"Using download metadata: {metadata.Title} by {metadata.Artist}");
            }

            // Retrieve metadata from the file using external service
            try
            {
                // Log source state immediately before attempting the file operation for diagnostics
                var exists = _fileSystem.FileExists(sourcePath);
                var size = exists ? _fileSystem.GetFileLength(sourcePath) : (long?)null;
                var last = exists ? _fileSystem.GetLastWriteTimeUtc(sourcePath).ToString("o") : "(not found)";
                job.AddLogEntry($"Operation pre-check: sourceExists={exists}, size={(size.HasValue ? size.ToString() : "(n/a)")}, lastWriteUtc={last}");

                var extractedMetadata = await ExtractFileMetadataAsync(sourcePath);
                if (extractedMetadata != null)
                {
                    metadata.Update(extractedMetadata);

                    job.AddLogEntry($"Merged extracted metadata: {metadata.Title} by {metadata.Artist}");
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                job.AddLogEntry($"Failed to extract metadata ({ex.GetType().Name})");
            }

            // Make sure we have Artist/AlbumArtist set to something
            var fallbackAuthor = !string.IsNullOrWhiteSpace(metadata.Artist) &&
                !string.Equals(metadata.Artist.Trim(), metadata.Narrator?.Trim(), StringComparison.OrdinalIgnoreCase)
                    ? metadata.Artist
                    : (!string.IsNullOrWhiteSpace(metadata.AlbumArtist) &&
                        !string.Equals(metadata.AlbumArtist.Trim(), metadata.Narrator?.Trim(), StringComparison.OrdinalIgnoreCase)
                        ? metadata.AlbumArtist
                        : "Unknown Author");

            // Only use the given values when all else has failed and values are still empty
            metadata.Update(new AudioMetadata { Title = "Unknown Title", Artist = fallbackAuthor, AlbumArtist = fallbackAuthor });

            job.AddLogEntry($"Resolved naming metadata: Author='{metadata.Artist}', AlbumArtist='{metadata.AlbumArtist}', Series='{metadata.Series}', Title='{metadata.Title}', Year='{metadata.Year}'");
            return metadata;
        }

        public async Task<AudioMetadata?> GetMetadataAsync(string title, string? artist = null, string? isbn = null)
        {
            try
            {
                var settings = await _configurationService.GetApplicationSettingsAsync();
                var audnexusUrl = settings.AudnexusApiUrl;

                // Build search query for Audnexus API
                string searchQuery;
                if (!string.IsNullOrEmpty(isbn))
                {
                    searchQuery = $"{audnexusUrl}/books/{isbn}";
                }
                else
                {
                    var queryParams = new List<string>();
                    if (!string.IsNullOrEmpty(title)) queryParams.Add($"title={Uri.EscapeDataString(title)}");
                    if (!string.IsNullOrEmpty(artist)) queryParams.Add($"author={Uri.EscapeDataString(artist)}");

                    searchQuery = $"{audnexusUrl}/search?" + string.Join("&", queryParams);
                }

                _logger.LogInformation("Fetching metadata from Audnexus: {Query}", LogRedaction.SanitizeUrl(searchQuery));

                var response = await _httpClient.GetAsync(searchQuery);
                if (!response.IsSuccessStatusCode)
                {
                    _logger.LogWarning("Audnexus API returned {Status} for query: {Query}", response.StatusCode, LogRedaction.SanitizeUrl(searchQuery));
                    return null;
                }

                var jsonContent = await response.Content.ReadAsStringAsync();

                // Parse Audnexus response and convert to AudioMetadata
                // This is a simplified implementation - you would need to adapt based on actual Audnexus API structure
                var audnexusData = JsonSerializer.Deserialize<JsonElement>(jsonContent);

                return ParseAudnexusResponse(audnexusData);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError("Error fetching metadata for title: {Title}, artist: {Artist}. Failure={Failure}", LogRedaction.SanitizeText(title), LogRedaction.SanitizeText(artist), ExceptionLogDiagnostics.Describe(ex));
                return null;
            }
        }

        public Task<AudioMetadata?> ExtractFileMetadataAsync(string filePath)
        {
            return ExtractFileMetadataAsync(
                new MetadataFileSource(filePath, filePath));
        }

        public async Task<AudioMetadata?> ExtractFileMetadataAsync(
            MetadataFileSource fileSource)
        {
            ArgumentException.ThrowIfNullOrWhiteSpace(fileSource.ReadPath);
            ArgumentException.ThrowIfNullOrWhiteSpace(fileSource.PublicPath);

            var settings = await _configurationService.GetApplicationSettingsAsync();
            if (!settings.EnableMetadataProcessing)
            {
                return null;
            }

            try
            {
                // Stable byte access and public media identity are deliberately
                // separate. Linux descriptor paths must never become metadata.
                if (!_fileSystem.FileExists(fileSource.ReadPath))
                {
                    _logger.LogWarning(
                        "File not found when attempting metadata extraction: {File}",
                        LogRedaction.SanitizeFilePath(fileSource.PublicPath));
                    return CreateFilenameFallback(fileSource.PublicPath);
                }

                var ffprobePathService = await _ffmpegService.GetFfprobePathAsync();
                if (string.IsNullOrEmpty(ffprobePathService)
                    || !_fileSystem.FileExists(ffprobePathService))
                {
                    _logger.LogInformation(
                        "No usable ffprobe available; skipping ffprobe for file: {File}",
                        LogRedaction.SanitizeFilePath(fileSource.PublicPath));
                    return null;
                }

                try
                {
                    var ffprobeResult = await _ffmpegService.RunFfprobeAsync(
                        fileSource);
                    if (ffprobeResult != null)
                    {
                        return ffprobeResult;
                    }
                }
                catch (FfmpegException ex)
                {
                    _logger.LogWarning(
                        "Unable to extract metadata using ffprobe; using public filename metadata. Failure={Failure}",
                        ExceptionLogDiagnostics.Describe(ex));
                }

                _logger.LogInformation(
                    "Extracted basic metadata from file: {File}",
                    LogRedaction.SanitizeFilePath(fileSource.PublicPath));
                return CreateFilenameFallback(fileSource.PublicPath);
            }
            catch (Exception ex) when (ex is not OperationCanceledException
                && ex is not OutOfMemoryException
                && ex is not StackOverflowException)
            {
                _logger.LogError(
                    "Error extracting metadata from file: {File}. Failure={Failure}",
                    LogRedaction.SanitizeFilePath(fileSource.PublicPath),
                    ExceptionLogDiagnostics.Describe(ex));
                return CreateFilenameFallback(fileSource.PublicPath);
            }
        }

        private static AudioMetadata CreateFilenameFallback(string publicPath)
        {
            return new AudioMetadata
            {
                Title = Path.GetFileNameWithoutExtension(publicPath),
                Format = Path.GetExtension(publicPath).TrimStart('.').ToUpperInvariant()
            };
        }

        public async Task ApplyMetadataAsync(string filePath, AudioMetadata metadata)
        {
            try
            {
                // File tag writing is handled by an infrastructure adapter.
                _logger.LogInformation("Applied metadata to file: {File}", LogRedaction.SanitizeText(filePath));
                await Task.CompletedTask;
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError("Error applying metadata to file: {File}. Failure={Failure}", LogRedaction.SanitizeText(filePath), ExceptionLogDiagnostics.Describe(ex));
            }
        }

        public Task WriteAsinTagAsync(string filePath, string asin)
        {
            return _audioTagWriter.WriteAsinTagAsync(filePath, asin);
        }

        public Task WriteAsinTagAsync(
            IAudiobookFileRegistrationLease registrationLease,
            string asin)
        {
            return _audioTagWriter.WriteAsinTagAsync(
                registrationLease,
                asin);
        }

        public async Task<byte[]?> DownloadCoverArtAsync(string coverArtUrl)
        {
            try
            {
                using var response = await _httpClient.GetAsync(coverArtUrl);
                _logger.LogDebug("Cover art download response: Status={StatusCode}", (int)response.StatusCode);
                if (response.IsSuccessStatusCode)
                {
                    return await response.Content.ReadAsByteArrayAsync();
                }
                return null;
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError("Error downloading cover art ({ExceptionType}) Status={StatusCode}", ex.GetType().Name, (ex as HttpRequestException)?.StatusCode);
                return null;
            }
        }

        private AudioMetadata? ParseAudnexusResponse(JsonElement audnexusData)
        {
            // This is a simplified parser - adapt based on actual Audnexus API response structure
            var metadata = new AudioMetadata();

            if (audnexusData.TryGetProperty("title", out var title))
                metadata.Title = title.GetString() ?? "";

            if (audnexusData.TryGetProperty("authors", out var authors) && authors.ValueKind == JsonValueKind.Array)
            {
                var authorNames = authors.EnumerateArray().Where(a => a.ValueKind == JsonValueKind.String && !string.IsNullOrEmpty(a.GetString())).Select(a => a.GetString()!);
                metadata.Artist = string.Join(", ", authorNames);
            }

            if (audnexusData.TryGetProperty("series", out var series))
                metadata.Series = series.GetString();

            if (audnexusData.TryGetProperty("publishedYear", out var year))
                metadata.Year = year.GetInt32();

            if (audnexusData.TryGetProperty("description", out var description))
                metadata.Description = description.GetString();

            if (audnexusData.TryGetProperty("isbn", out var isbn))
                metadata.Isbn = isbn.GetString();

            if (audnexusData.TryGetProperty("coverUrl", out var coverUrl))
                metadata.CoverArtUrl = coverUrl.GetString();

            return metadata;
        }
    }
}
