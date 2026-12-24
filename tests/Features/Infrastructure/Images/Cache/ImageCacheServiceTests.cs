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
using System.Net;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Images.Cache
{
    [Trait("Name", "ImageCacheServiceTests")]
    [Trait("Category", "Cache")]
    public class ImageCacheServiceTests : BaseTests
    {
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task RejectedImage_ReportsReasonWithoutSignedUrl(bool oversized)
        {
            // Given
            const string secret = "signed-image-settings-only-token";
            var url = "https://93.184.216.34/cover/" + secret + "?signature=" + secret;
            var root = Path.Join(Path.GetTempPath(), "image-diagnostic-" + Guid.NewGuid().ToString("N"));
            var logs = new CredentialLogRecorder<ImageCacheService>();
            var pathService = new Mock<IApplicationPathService>();
            pathService.SetupGet(service => service.ContentRootPath).Returns(root);
            foreach (var bucket in new[] { "temp", "library", "authors", "series" })
            {
                pathService.Setup(service => service.ResolveFromConfig("cache", "images", bucket))
                    .Returns(Path.Join(root, "config", "cache", "images", bucket));
            }

            using var response = new HttpResponseMessage(System.Net.HttpStatusCode.OK)
            {
                Content = new ByteArrayContent([1, 2, 3])
            };
            response.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(
                oversized ? "image/jpeg" : "application/" + secret);
            if (oversized)
                response.Content.Headers.ContentLength = int.MaxValue;

            using var http = new HttpClient(new DelegatingHandlerMock((request, _) =>
            {
                Assert.Equal(url, request.RequestUri!.OriginalString);
                Assert.True(request.Options.TryGetValue(HttpDiagnosticContext.Key, out var diagnostic));
                Assert.Equal("Image.Download", diagnostic!.Operation);
                Assert.Equal("[destination omitted]", diagnostic.Destination);
                response.RequestMessage = request;
                return Task.FromResult(response);
            }));

            try
            {
                using var scope = MetadataLookupFailureScope.Begin();
                using var service = new ImageCacheService(logs, http, pathService.Object);

                // When
                var download = await service.DownloadAndCacheImageAsync(url, "AUDIT123");

                // Then
                Assert.Null(download);
                logs.AssertNoCredentials(secret);
                Assert.Contains(logs.Lines, line => line.Contains(oversized ? "exceeds" : "unsupported content type", StringComparison.Ordinal));
                Assert.Contains(logs.Lines, line => line.Contains("Status=200", StringComparison.Ordinal));
                Assert.False(await service.IsKnownMissingAsync("AUDIT123"));
                Assert.True(scope.HasFailure);
            }
            finally
            {
                if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
            }
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_StatusFailureLog_RedactsUrlPathAndQuery()
        {
            // Given
            const string secret = "signed-image-secret-token";
            var url = "https://93.184.216.34/cover/" + secret + "?signature=" + secret;
            var root = Path.Join(Path.GetTempPath(), "image-redaction-" + Guid.NewGuid().ToString("N"));
            var logs = new CredentialLogRecorder<ImageCacheService>();
            var pathService = new Mock<IApplicationPathService>();
            pathService.SetupGet(service => service.ContentRootPath).Returns(root);
            foreach (var bucket in new[] { "temp", "library", "authors", "series" })
            {
                pathService.Setup(service => service.ResolveFromConfig("cache", "images", bucket))
                    .Returns(Path.Join(root, "config", "cache", "images", bucket));
            }

            using var http = new HttpClient(new DelegatingHandlerMock((request, _) =>
            {
                var response = new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
                {
                    RequestMessage = request
                };
                return Task.FromResult(response);
            }));

            try
            {
                using var service = new ImageCacheService(logs, http, pathService.Object);

                // When
                var download = await service.DownloadAndCacheImageAsync(url, "AUDIT456");

                // Then
                Assert.Null(download);
                logs.AssertNoCredentials(secret);
                Assert.Contains(logs.Lines, line => line.Contains("failed with status code 503", StringComparison.Ordinal));
                Assert.Contains(logs.Lines, line => line.Contains("https://93.184.216.34", StringComparison.Ordinal));
                Assert.DoesNotContain(logs.Lines, line => line.Contains("/cover/", StringComparison.Ordinal));
            }
            finally
            {
                if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
            }
        }

        [Fact]
        public void GetCachedImageVersion_ChangesWhenCachedFileIsRewritten()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var imagePath = Path.Join(layout.LibraryCachePath, "B0VERSION1.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(imagePath)!);
            File.WriteAllBytes(imagePath, new byte[] { 1, 2, 3, 4 });

            // When
            var first = layout.Service.GetCachedImageVersion("/config/cache/images/library/B0VERSION1.jpg");

            // Then
            Assert.NotNull(first);

            File.WriteAllBytes(imagePath, new byte[] { 1, 2, 3, 4, 5, 6 });
            File.SetLastWriteTimeUtc(imagePath, DateTime.UtcNow.AddMinutes(5));
            var second = layout.Service.GetCachedImageVersion("/config/cache/images/library/B0VERSION1.jpg");

            Assert.NotNull(second);
            Assert.NotEqual(first, second);
            Assert.Null(layout.Service.GetCachedImageVersion("https://example.com/cover.jpg"));
            Assert.Null(layout.Service.GetCachedImageVersion("/config/cache/images/library/missing.jpg"));
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_UsesApplicationPathServiceCachePaths()
        {
            var tempRoot = FileService.GetTempPath();
            var repoApiRoot = Path.Join(tempRoot, "listenarr.api");
            var tempCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "temp");
            var libraryCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "library");
            var authorCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "authors");
            var seriesCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "series");

            using var httpClient = new HttpClient();

            var applicationPathService = new Mock<IApplicationPathService>();
            applicationPathService.SetupGet(service => service.ContentRootPath).Returns(repoApiRoot);
            applicationPathService
                .Setup(service => service.ResolveFromConfig("cache", "images", "temp"))
                .Returns(tempCachePath);
            applicationPathService
                .Setup(service => service.ResolveFromConfig("cache", "images", "library"))
                .Returns(libraryCachePath);
            applicationPathService
                .Setup(service => service.ResolveFromConfig("cache", "images", "authors"))
                .Returns(authorCachePath);
            applicationPathService
                .Setup(service => service.ResolveFromConfig("cache", "images", "series"))
                .Returns(seriesCachePath);

            var service = new ImageCacheService(
                Mock.Of<ILogger<ImageCacheService>>(),
                httpClient,
                applicationPathService.Object);

            var repoTempImage = Path.Join(tempCachePath, "AUTHOR123.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(repoTempImage)!);
            await File.WriteAllBytesAsync(repoTempImage, new byte[] { 1, 2, 3, 4 });

            var relativePath = await service.MoveToAuthorLibraryStorageAsync("AUTHOR123");

            var expectedAuthorImage = Path.Join(authorCachePath, "AUTHOR123.jpg");

            Assert.Equal("config/cache/images/authors/AUTHOR123.jpg", relativePath);
            Assert.True(File.Exists(expectedAuthorImage));
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_DoesNotEscapeCacheRootForTraversalIdentifier()
        {
            var tempRoot = FileService.GetTempPath();
            var repoApiRoot = Path.Join(tempRoot, "listenarr.api");
            var tempCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "temp");
            var libraryCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "library");
            var authorCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "authors");
            var seriesCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "series");
            var outsidePath = Path.Join(repoApiRoot, "config", "cache", "images", "outside.jpg");

            using var httpClient = new HttpClient();
            var applicationPathService = new Mock<IApplicationPathService>();
            applicationPathService.SetupGet(service => service.ContentRootPath).Returns(repoApiRoot);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "temp")).Returns(tempCachePath);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "library")).Returns(libraryCachePath);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "authors")).Returns(authorCachePath);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "series")).Returns(seriesCachePath);

            var service = new ImageCacheService(
                Mock.Of<ILogger<ImageCacheService>>(),
                httpClient,
                applicationPathService.Object);

            var relativePath = await service.MoveToAuthorLibraryStorageAsync("../outside");

            Assert.Null(relativePath);
            Assert.False(File.Exists(outsidePath));
        }

        [Fact]
        public async Task RegionalMissingMarkers_AreIsolatedAndNormalizeRegionCase()
        {
            // Given
            using var layout = new ImageCacheTestLayout();

            // When
            await layout.Service.MarkMissingAsync("B0REGION01", " US ");

            // Then
            Assert.True(await layout.Service.IsKnownMissingAsync("B0REGION01", "us"));
            Assert.False(await layout.Service.IsKnownMissingAsync("B0REGION01", "uk"));
            Assert.False(await layout.Service.IsKnownMissingAsync("B0REGION01"));
            Assert.False(await layout.Service.IsKnownMissingAsync("OTHER", "us"));
        }

        [Fact]
        public async Task ClearMissingAsync_ClearsAllRegionsAndPreservesOtherIdentifiers()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            await layout.Service.MarkMissingAsync("B0REGION01");
            await layout.Service.MarkMissingAsync("B0REGION01", "us");
            await layout.Service.MarkMissingAsync("B0REGION01", "uk");
            await layout.Service.MarkMissingAsync("OTHER", "us");

            // When
            await layout.Service.ClearMissingAsync("B0REGION01");

            // Then
            Assert.False(await layout.Service.IsKnownMissingAsync("B0REGION01"));
            Assert.False(await layout.Service.IsKnownMissingAsync("B0REGION01", "us"));
            Assert.False(await layout.Service.IsKnownMissingAsync("B0REGION01", "uk"));
            Assert.True(await layout.Service.IsKnownMissingAsync("OTHER", "us"));
            Assert.Single(Directory.GetFiles(layout.NegativeCachePath));
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task RegionalMissingMarkers_ExpireOnReadAndDuringCleanup(bool cleanup)
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            await layout.Service.MarkMissingAsync("B0REGION01", "us");
            var markerPath = Assert.Single(Directory.GetFiles(layout.NegativeCachePath));
            File.SetLastWriteTimeUtc(markerPath, DateTime.UtcNow - TimeSpan.FromHours(25));

            // When
            if (cleanup) await layout.Service.ClearExpiredMissingMarkersAsync();

            // Then
            Assert.False(await layout.Service.IsKnownMissingAsync("B0REGION01", "us"));
            Assert.False(File.Exists(markerPath));
        }

        [Fact]
        public async Task MarkMissingAsync_WritesMarkerInNegativeCacheFolder_AndIsKnownMissingReturnsTrue()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;

            Assert.False(await service.IsKnownMissingAsync("B000MISS01"));

            // When
            await service.MarkMissingAsync("B000MISS01");

            // Then
            Assert.True(await service.IsKnownMissingAsync("B000MISS01"));
            Assert.True(File.Exists(Path.Join(layout.NegativeCachePath, "B000MISS01.missing")));
        }

        [Fact]
        public async Task IsKnownMissingAsync_ReturnsFalse_WhenMarkerIsOlderThanTheNegativeCacheWindow()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;

            await service.MarkMissingAsync("B000OLD001");
            var markerPath = Path.Join(layout.NegativeCachePath, "B000OLD001.missing");
            File.SetLastWriteTimeUtc(markerPath, DateTime.UtcNow - TimeSpan.FromHours(25));

            // When
            var knownMissing = await service.IsKnownMissingAsync("B000OLD001");

            // Then
            Assert.False(knownMissing);
            Assert.False(File.Exists(markerPath));
        }

        [Fact]
        public async Task ClearMissingAsync_RemovesTheMarker()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;
            await service.MarkMissingAsync("B000CLEAR1");

            // When
            await service.ClearMissingAsync("B000CLEAR1");

            // Then
            Assert.False(await service.IsKnownMissingAsync("B000CLEAR1"));
            Assert.False(File.Exists(Path.Join(layout.NegativeCachePath, "B000CLEAR1.missing")));
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_ClearsTheMissingMarker()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;

            await service.MarkMissingAsync("AUTHOR123");
            var tempImage = Path.Join(layout.TempCachePath, "AUTHOR123.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(tempImage)!);
            await File.WriteAllBytesAsync(tempImage, new byte[] { 1, 2, 3, 4 });

            // When
            var relativePath = await service.MoveToAuthorLibraryStorageAsync("AUTHOR123");

            // Then
            Assert.Equal("config/cache/images/authors/AUTHOR123.jpg", relativePath);
            Assert.False(await service.IsKnownMissingAsync("AUTHOR123"));
        }

        [Fact]
        public async Task MoveToLibraryStorageAsync_PreservesSourceFileExtension()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;

            var tempImage = Path.Join(layout.TempCachePath, "BOOKPNG001.png");
            Directory.CreateDirectory(Path.GetDirectoryName(tempImage)!);
            await File.WriteAllBytesAsync(tempImage, new byte[] { 1, 2, 3, 4 });

            // When
            var relativePath = await service.MoveToLibraryStorageAsync("BOOKPNG001");

            // Then
            Assert.Equal("config/cache/images/library/BOOKPNG001.png", relativePath);
            Assert.True(File.Exists(Path.Join(layout.LibraryCachePath, "BOOKPNG001.png")));
            Assert.False(File.Exists(tempImage));
        }

        [Fact]
        public async Task MoveToSeriesLibraryStorageAsync_PreservesSourceFileExtension()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;

            var tempImage = Path.Join(layout.TempCachePath, "SERIESPNG1.webp");
            Directory.CreateDirectory(Path.GetDirectoryName(tempImage)!);
            await File.WriteAllBytesAsync(tempImage, new byte[] { 1, 2, 3, 4 });

            // When
            var relativePath = await service.MoveToSeriesLibraryStorageAsync("SERIESPNG1");

            // Then
            Assert.Equal("config/cache/images/series/SERIESPNG1.webp", relativePath);
            Assert.True(File.Exists(Path.Join(layout.SeriesCachePath, "SERIESPNG1.webp")));
            Assert.False(File.Exists(tempImage));
        }

        [Fact]
        public async Task MarkMissingAsync_DoesNotEscapeNegativeCacheRootForTraversalIdentifier()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;

            // When
            await service.MarkMissingAsync("../outside");

            // Then
            var outsideMarker = Path.Join(layout.RepoApiRoot, "config", "cache", "images", "outside.missing");
            Assert.False(File.Exists(outsideMarker));
            Assert.True(await service.IsKnownMissingAsync("../outside"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_SkipsDownload_WhenFreshMissingMarkerExists()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;
            await service.MarkMissingAsync("B000SKIP01");

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000SKIP01");

            // Then
            Assert.Null(path);
            Assert.Equal(0, layout.HttpRequestCount);
            Assert.True(await service.IsKnownMissingAsync("B000SKIP01"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_IgnoresFreshMissingMarker_WhenHonorFlagIsFalse()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;
            await service.MarkMissingAsync("B000FORCE1");

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000FORCE1", honorMissingMarker: false);

            // Then
            Assert.Equal("config/cache/images/temp/B000FORCE1.jpg", path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B000FORCE1"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_ReturnsExistingCachedImage_WhenFreshMissingMarkerExists()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;
            await service.MarkMissingAsync("B000EXIST1");
            var tempImage = Path.Join(layout.TempCachePath, "B000EXIST1.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(tempImage)!);
            await File.WriteAllBytesAsync(tempImage, new byte[] { 1, 2, 3, 4 });

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000EXIST1");

            // Then
            Assert.Equal("config/cache/images/temp/B000EXIST1.jpg", path);
            Assert.Equal(0, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B000EXIST1"));
        }

        [Theory]
        [InlineData(HttpStatusCode.NotFound)]
        [InlineData(HttpStatusCode.Gone)]
        public async Task DownloadAndCacheImageAsync_RecordsMissingMarker_WhenServerReturnsDefinitiveMissingStatus(HttpStatusCode statusCode)
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse(statusCode));
            var service = layout.Service;

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000404AA");

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.True(await service.IsKnownMissingAsync("B000404AA"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_DoesNotRecordMissingMarker_WhenServerReturnsServerError()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse(HttpStatusCode.InternalServerError));
            var service = layout.Service;

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000500AA");

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B000500AA"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_DoesNotRecordMissingMarker_WhenContentTypeIsNotAnImage()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse(
                mediaType: "text/html",
                bytes: System.Text.Encoding.UTF8.GetBytes("<html></html>")));
            var service = layout.Service;
            using var scope = MetadataLookupFailureScope.Begin();

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000HTML01");

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B000HTML01"));
            Assert.True(scope.HasFailure);
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_DoesNotRecordMissingMarker_WhenImageIsPlaceholder()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse(mediaType: "image/gif", bytes: new byte[16]));
            var service = layout.Service;
            using var scope = MetadataLookupFailureScope.Begin();

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000TINY01");

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B000TINY01"));
            Assert.True(scope.HasFailure);
        }

        [FileLinkFact]
        public async Task DownloadAndCacheImageAsync_BlockedCacheWrite_ReportsFailureWithoutMissMarker()
        {
            // Given
            const string identifier = "B0BLOCKED1";
            var url = "https://93.184.216.34/cover.gif";
            var gifBytes = new byte[2048];
            gifBytes[0] = (byte)'G';
            gifBytes[1] = (byte)'I';
            gifBytes[2] = (byte)'F';
            gifBytes[3] = (byte)'8';
            gifBytes[4] = (byte)'9';
            gifBytes[5] = (byte)'a';
            gifBytes[6] = 2;
            gifBytes[8] = 2;
            var logs = new CredentialLogRecorder<ImageCacheService>();
            using var layout = new ImageCacheTestLayout(_ => ImageResponse(
                mediaType: "image/gif",
                bytes: gifBytes));
            using var service = layout.CreateService(layout.Handler, logs);
            var tempImagePath = Path.Join(layout.TempCachePath, identifier + ".gif");
            var outsidePath = Path.Join(layout.TempRoot, "outside-target.gif");
            var outsideBytes = new byte[16];
            await File.WriteAllBytesAsync(outsidePath, outsideBytes);
            File.CreateSymbolicLink(tempImagePath, outsidePath);
            using var scope = MetadataLookupFailureScope.Begin();

            // When
            var path = await service.DownloadAndCacheImageAsync(url, identifier);

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync(identifier));
            Assert.Empty(Directory.GetFiles(layout.NegativeCachePath));
            Assert.True(scope.HasFailure);
            Assert.Contains(logs.Lines, line => line.Contains("Blocked image cache write", StringComparison.Ordinal));
            Assert.Equal(outsideBytes, await File.ReadAllBytesAsync(outsidePath));
        }

        [Theory]
        [InlineData("http://localhost/cover.jpg")]
        [InlineData("http://0.0.0.0/cover.jpg")]
        [InlineData("http://100.64.0.1/cover.jpg")]
        [InlineData("http://[::1]/cover.jpg")]
        [InlineData("http://[::ffff:10.0.0.1]/cover.jpg")]
        public async Task DownloadAndCacheImageAsync_RecordsMissingMarker_WhenUrlIsBlocked(string blockedUrl)
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;

            // When
            var path = await service.DownloadAndCacheImageAsync(blockedUrl, "B00BLOCKED");

            // Then
            Assert.Null(path);
            Assert.Equal(0, layout.HttpRequestCount);
            Assert.True(await service.IsKnownMissingAsync("B00BLOCKED"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_RecordsMissingMarker_WhenRedirectTargetIsBlocked()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ =>
            {
                var response = new HttpResponseMessage(HttpStatusCode.Found);
                response.Headers.Location = new Uri("http://127.0.0.1/cover.jpg");
                return response;
            });
            var service = layout.Service;

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B00REDIR01");

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.True(await service.IsKnownMissingAsync("B00REDIR01"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_ReturnsExistingCachedImage_WhenUrlIsBlocked()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;
            var libraryImage = Path.Join(layout.LibraryCachePath, "B000CACHE1.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(libraryImage)!);
            await File.WriteAllBytesAsync(libraryImage, new byte[] { 1, 2, 3, 4 });

            // When
            var path = await service.DownloadAndCacheImageAsync("http://localhost/cover.jpg", "B000CACHE1");

            // Then
            Assert.Equal("config/cache/images/library/B000CACHE1.jpg", path);
            Assert.Equal(0, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B000CACHE1"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_DoesNotRefreshMarker_WhenSkippingFreshMarker()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;
            await service.MarkMissingAsync("B000SKIP02");
            var markerPath = Path.Join(layout.NegativeCachePath, "B000SKIP02.missing");
            File.SetLastWriteTimeUtc(markerPath, DateTime.UtcNow.AddHours(-2));
            var expectedWriteTime = File.GetLastWriteTimeUtc(markerPath);

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000SKIP02");

            // Then
            Assert.Null(path);
            Assert.Equal(0, layout.HttpRequestCount);
            Assert.Equal(expectedWriteTime, File.GetLastWriteTimeUtc(markerPath));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_WithHonorFlagFalse_DoesNotRefreshExistingMarkerOnFailure()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse(HttpStatusCode.NotFound));
            var service = layout.Service;
            await service.MarkMissingAsync("B000NOMRK1");
            var markerPath = Path.Join(layout.NegativeCachePath, "B000NOMRK1.missing");
            File.SetLastWriteTimeUtc(markerPath, DateTime.UtcNow.AddHours(-2));
            var expectedWriteTime = File.GetLastWriteTimeUtc(markerPath);

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B000NOMRK1", honorMissingMarker: false);

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.True(await service.IsKnownMissingAsync("B000NOMRK1"));
            Assert.Equal(expectedWriteTime, File.GetLastWriteTimeUtc(markerPath));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_DoesNotRecordMissingMarker_WhenTransportFails()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => throw new HttpRequestException("network down"));
            var service = layout.Service;

            // When
            var path = await service.DownloadAndCacheImageAsync(ImageUrl, "B00NETFAIL");

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B00NETFAIL"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_RecordsMissingMarker_WhenUrlIsGreyPixelPlaceholder()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;

            // When
            var path = await service.DownloadAndCacheImageAsync("https://93.184.216.34/grey-pixel.gif", "B00GREY001");

            // Then
            Assert.Null(path);
            Assert.Equal(0, layout.HttpRequestCount);
            Assert.True(await service.IsKnownMissingAsync("B00GREY001"));
        }

        [Fact]
        public async Task DownloadAndCacheImageAsync_CandidateLoopContinues_AfterFailedCandidateWithHonorFlagFalse()
        {
            // Given
            var requestCount = 0;
            using var layout = new ImageCacheTestLayout(_ =>
            {
                requestCount++;
                return requestCount == 1 ? ImageResponse(HttpStatusCode.NotFound) : ImageResponse();
            });
            var service = layout.Service;

            // When
            var first = await service.DownloadAndCacheImageAsync("https://93.184.216.34/first.jpg", "B00FALL001", honorMissingMarker: false);
            var second = await service.DownloadAndCacheImageAsync("https://93.184.216.34/second.jpg", "B00FALL001", honorMissingMarker: false);

            // Then
            Assert.Null(first);
            Assert.Equal("config/cache/images/temp/B00FALL001.jpg", second);
            Assert.Equal(2, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("B00FALL001"));
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_ReturnsExistingLibraryImage_WhenFreshMissingMarkerExists()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageResponse());
            var service = layout.Service;
            await service.MarkMissingAsync("B000MOVE01");
            var libraryImage = Path.Join(layout.LibraryCachePath, "B000MOVE01.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(libraryImage)!);
            await File.WriteAllBytesAsync(libraryImage, new byte[] { 1, 2, 3, 4 });

            // When
            var path = await service.MoveToAuthorLibraryStorageAsync("B000MOVE01", ImageUrl);

            // Then
            Assert.Equal("config/cache/images/library/B000MOVE01.jpg", path);
            Assert.Equal(0, layout.HttpRequestCount);
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_WithForceRefresh_IgnoresFreshMissingMarkerAndReplacesImage()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            var service = layout.Service;
            await service.MarkMissingAsync("AUTHOR123");
            var authorImage = Path.Join(layout.AuthorCachePath, "AUTHOR123.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(authorImage)!);
            await File.WriteAllBytesAsync(authorImage, new byte[] { 9, 9, 9, 9 });

            // When
            var path = await service.MoveToAuthorLibraryStorageAsync("AUTHOR123", ImageUrl, forceRefresh: true);

            // Then
            Assert.Equal("config/cache/images/authors/AUTHOR123.jpg", path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("AUTHOR123"));
            Assert.Equal(new byte[] { 1, 2, 3, 4 }, await File.ReadAllBytesAsync(authorImage));
        }

        [Fact]
        public async Task MoveToSeriesLibraryStorageAsync_WithForceRefresh_IgnoresFreshMissingMarkerAndReplacesImage()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            var service = layout.Service;
            await service.MarkMissingAsync("SERIES123");
            var seriesImage = Path.Join(layout.SeriesCachePath, "SERIES123.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(seriesImage)!);
            await File.WriteAllBytesAsync(seriesImage, new byte[] { 9, 9, 9, 9 });

            // When
            var path = await service.MoveToSeriesLibraryStorageAsync("SERIES123", ImageUrl, forceRefresh: true);

            // Then
            Assert.Equal("config/cache/images/series/SERIES123.jpg", path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.False(await service.IsKnownMissingAsync("SERIES123"));
            Assert.Equal(new byte[] { 1, 2, 3, 4 }, await File.ReadAllBytesAsync(seriesImage));
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_WithForceRefresh_ReturnsNullAfterSingleFailedAttempt()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ =>
                ImageCacheTestLayout.CreateImageResponse(HttpStatusCode.NotFound));
            var service = layout.Service;

            // When
            var path = await service.MoveToAuthorLibraryStorageAsync("AUTHOR123", ImageUrl, forceRefresh: true);

            // Then
            Assert.Null(path);
            Assert.Equal(1, layout.HttpRequestCount);
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_WithForceRefresh_MovesRefreshedPngIntoAuthorStorage()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ =>
                ImageCacheTestLayout.CreateImageResponse(mediaType: "image/png"));
            var service = layout.Service;

            // When
            var path = await service.MoveToAuthorLibraryStorageAsync("AUTHOR123", ImageUrl, forceRefresh: true);

            // Then
            Assert.Equal("config/cache/images/authors/AUTHOR123.png", path);
            Assert.Equal(1, layout.HttpRequestCount);
            Assert.True(File.Exists(Path.Join(layout.AuthorCachePath, "AUTHOR123.png")));
        }

        [Theory]
        [InlineData("library", "B00CONC001", "config/cache/images/library/B00CONC001.jpg")]
        [InlineData("author", "AUTHORCONC1", "config/cache/images/authors/AUTHORCONC1.jpg")]
        [InlineData("series", "SERIESCONC1", "config/cache/images/series/SERIESCONC1.jpg")]
        public async Task PromoteTemporaryImage_ConcurrentCallers_AllReturnSamePermanentPath(
            string storage, string identifier, string expectedRelativePath)
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var releaseDownload = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var downloadStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var requestCount = 0;
            using var handler = new DelegatingHandlerMock(async (request, cancellationToken) =>
            {
                Interlocked.Increment(ref requestCount);
                downloadStarted.TrySetResult();
                await releaseDownload.Task.WaitAsync(cancellationToken);
                return ImageResponse();
            });
            using var service = layout.CreateService(handler);
            var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var calls = Enumerable.Range(0, 12)
                .Select(_ => Task.Run(async () =>
                {
                    await start.Task;
                    return storage switch
                    {
                        "library" => await service.MoveToLibraryStorageAsync(identifier, ImageUrl),
                        "author" => await service.MoveToAuthorLibraryStorageAsync(identifier, ImageUrl),
                        _ => await service.MoveToSeriesLibraryStorageAsync(identifier, ImageUrl),
                    };
                }))
                .ToArray();

            // When
            start.SetResult();
            await downloadStarted.Task;
            await Task.Delay(50);
            releaseDownload.SetResult();

            var results = await Task.WhenAll(calls);

            // Then
            Assert.All(results, result => Assert.Equal(expectedRelativePath, result));
            Assert.Equal(1, requestCount);
            Assert.True(File.Exists(Path.Join(layout.RepoApiRoot, expectedRelativePath)));
        }

        [Theory]
        [InlineData("library", "B00CROSS01", "config/cache/images/library/B00CROSS01.jpg")]
        [InlineData("author", "AUTHORCROSS1", "config/cache/images/authors/AUTHORCROSS1.jpg")]
        [InlineData("series", "SERIESCROSS1", "config/cache/images/series/SERIESCROSS1.jpg")]
        public async Task PromoteTemporaryImage_TwoServiceInstances_UseDestinationFallback(
            string storage, string identifier, string expectedRelativePath)
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var logsA = new CredentialLogRecorder<ImageCacheService>();
            var logsB = new CredentialLogRecorder<ImageCacheService>();
            using var serviceA = layout.CreateService(layout.Handler, logsA);
            using var serviceB = layout.CreateService(layout.Handler, logsB);
            var tempImagePath = Path.Join(layout.TempCachePath, identifier + ".jpg");
            await File.WriteAllBytesAsync(tempImagePath, new byte[] { 1, 2, 3, 4 });

            var arrived = 0;
            var serviceBAtGate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseServiceB = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            serviceA.BeforePromotionMoveAsync = _ =>
            {
                Interlocked.Increment(ref arrived);
                return Task.CompletedTask;
            };
            serviceB.BeforePromotionMoveAsync = _ =>
            {
                Interlocked.Increment(ref arrived);
                serviceBAtGate.TrySetResult();
                return releaseServiceB.Task.WaitAsync(TimeSpan.FromSeconds(10));
            };

            Task<string?> PromoteAsync(ImageCacheService service) => storage switch
            {
                "library" => service.MoveToLibraryStorageAsync(identifier),
                "author" => service.MoveToAuthorLibraryStorageAsync(identifier),
                _ => service.MoveToSeriesLibraryStorageAsync(identifier)
            };

            // When: both services pass their pre-move checks, one completes the move,
            // then the other service uses the destination fallback.
            var serviceBTask = PromoteAsync(serviceB);
            await serviceBAtGate.Task.WaitAsync(TimeSpan.FromSeconds(10));
            var resultA = await PromoteAsync(serviceA);
            releaseServiceB.TrySetResult();
            var resultB = await serviceBTask;
            var results = new[] { resultA, resultB };

            // Then
            Assert.All(results, result => Assert.Equal(expectedRelativePath, result));
            Assert.Equal(2, arrived);
            Assert.False(File.Exists(tempImagePath));
            Assert.True(File.Exists(Path.Join(layout.RepoApiRoot, expectedRelativePath)));
            Assert.DoesNotContain(logsA.Lines, line => line.Contains("promotion completed concurrently", StringComparison.Ordinal));
            Assert.Contains(logsB.Lines, line => line.Contains("promotion completed concurrently", StringComparison.Ordinal));
        }

        [Fact]
        public async Task ClearExpiredMissingMarkersAsync_RemovesOnlyExpiredMarkers()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var service = layout.Service;
            await service.MarkMissingAsync("B000OLD001");
            await service.MarkMissingAsync("B000FRESH1");
            var oldMarker = Path.Join(layout.NegativeCachePath, "B000OLD001.missing");
            var freshMarker = Path.Join(layout.NegativeCachePath, "B000FRESH1.missing");
            File.SetLastWriteTimeUtc(oldMarker, DateTime.UtcNow - TimeSpan.FromHours(25));

            // When
            await service.ClearExpiredMissingMarkersAsync();

            // Then
            Assert.False(File.Exists(oldMarker));
            Assert.True(File.Exists(freshMarker));
            Assert.True(await service.IsKnownMissingAsync("B000FRESH1"));
        }

        private static HttpResponseMessage ImageResponse(
            HttpStatusCode statusCode = HttpStatusCode.OK,
            string mediaType = "image/jpeg",
            byte[]? bytes = null)
        {
            return ImageCacheTestLayout.CreateImageResponse(statusCode, mediaType, bytes);
        }

        private const string ImageUrl = "https://93.184.216.34/cover.jpg";
    }
}
