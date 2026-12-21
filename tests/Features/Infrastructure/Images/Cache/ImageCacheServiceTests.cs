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
                var service = new ImageCacheService(logs, http, pathService.Object);
                Assert.Null(await service.DownloadAndCacheImageAsync(url, "AUDIT123"));
                logs.AssertNoCredentials(secret);
                Assert.Contains(logs.Lines, line => line.Contains(oversized ? "exceeds" : "unsupported content type", StringComparison.Ordinal));
                Assert.Contains(logs.Lines, line => line.Contains("Status=200", StringComparison.Ordinal));
            }
            finally
            {
                if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
            }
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
        public async Task MarkMissingAsync_WritesMarkerInNegativeCacheFolder_AndIsKnownMissingReturnsTrue()
        {
            var layout = CreateCacheLayout();
            using var service = layout.Service;

            Assert.False(await service.IsKnownMissingAsync("B000MISS01"));

            await service.MarkMissingAsync("B000MISS01");

            Assert.True(await service.IsKnownMissingAsync("B000MISS01"));
            Assert.True(File.Exists(Path.Join(layout.NegativeCachePath, "B000MISS01.missing")));
        }

        [Fact]
        public async Task IsKnownMissingAsync_ReturnsFalse_WhenMarkerIsOlderThanTheNegativeCacheWindow()
        {
            var layout = CreateCacheLayout();
            using var service = layout.Service;

            await service.MarkMissingAsync("B000OLD001");
            var markerPath = Path.Join(layout.NegativeCachePath, "B000OLD001.missing");
            File.SetLastWriteTimeUtc(markerPath, DateTime.UtcNow - TimeSpan.FromHours(25));

            Assert.False(await service.IsKnownMissingAsync("B000OLD001"));
            Assert.False(File.Exists(markerPath));
        }

        [Fact]
        public async Task ClearMissingAsync_RemovesTheMarker()
        {
            var layout = CreateCacheLayout();
            using var service = layout.Service;

            await service.MarkMissingAsync("B000CLEAR1");
            await service.ClearMissingAsync("B000CLEAR1");

            Assert.False(await service.IsKnownMissingAsync("B000CLEAR1"));
            Assert.False(File.Exists(Path.Join(layout.NegativeCachePath, "B000CLEAR1.missing")));
        }

        [Fact]
        public async Task MoveToAuthorLibraryStorageAsync_ClearsTheMissingMarker()
        {
            var layout = CreateCacheLayout();
            using var service = layout.Service;

            await service.MarkMissingAsync("AUTHOR123");
            var tempImage = Path.Join(layout.TempCachePath, "AUTHOR123.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(tempImage)!);
            await File.WriteAllBytesAsync(tempImage, new byte[] { 1, 2, 3, 4 });

            var relativePath = await service.MoveToAuthorLibraryStorageAsync("AUTHOR123");

            Assert.Equal("config/cache/images/authors/AUTHOR123.jpg", relativePath);
            Assert.False(await service.IsKnownMissingAsync("AUTHOR123"));
        }

        [Fact]
        public async Task MoveToLibraryStorageAsync_PreservesSourceFileExtension()
        {
            var layout = CreateCacheLayout();
            using var service = layout.Service;

            var tempImage = Path.Join(layout.TempCachePath, "BOOKPNG001.png");
            Directory.CreateDirectory(Path.GetDirectoryName(tempImage)!);
            await File.WriteAllBytesAsync(tempImage, new byte[] { 1, 2, 3, 4 });

            var relativePath = await service.MoveToLibraryStorageAsync("BOOKPNG001");

            Assert.Equal("config/cache/images/library/BOOKPNG001.png", relativePath);
            Assert.True(File.Exists(Path.Join(layout.LibraryCachePath, "BOOKPNG001.png")));
            Assert.False(File.Exists(tempImage));
        }

        [Fact]
        public async Task MoveToSeriesLibraryStorageAsync_PreservesSourceFileExtension()
        {
            var layout = CreateCacheLayout();
            using var service = layout.Service;

            var tempImage = Path.Join(layout.TempCachePath, "SERIESPNG1.webp");
            Directory.CreateDirectory(Path.GetDirectoryName(tempImage)!);
            await File.WriteAllBytesAsync(tempImage, new byte[] { 1, 2, 3, 4 });

            var relativePath = await service.MoveToSeriesLibraryStorageAsync("SERIESPNG1");

            Assert.Equal("config/cache/images/series/SERIESPNG1.webp", relativePath);
            Assert.True(File.Exists(Path.Join(layout.SeriesCachePath, "SERIESPNG1.webp")));
            Assert.False(File.Exists(tempImage));
        }

        [Fact]
        public async Task MarkMissingAsync_DoesNotEscapeNegativeCacheRootForTraversalIdentifier()
        {
            var layout = CreateCacheLayout();
            using var service = layout.Service;

            await service.MarkMissingAsync("../outside");

            var outsideMarker = Path.Join(layout.RepoApiRoot, "config", "cache", "images", "outside.missing");
            Assert.False(File.Exists(outsideMarker));
            Assert.True(await service.IsKnownMissingAsync("../outside"));
        }

        private sealed record CacheLayout(
            ImageCacheService Service,
            string RepoApiRoot,
            string TempCachePath,
            string LibraryCachePath,
            string AuthorCachePath,
            string SeriesCachePath,
            string NegativeCachePath);

        private CacheLayout CreateCacheLayout()
        {
            var tempRoot = Path.Join(FileService.GetTempPath(), Guid.NewGuid().ToString("N"));
            var repoApiRoot = Path.Join(tempRoot, "listenarr.api");
            var tempCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "temp");
            var libraryCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "library");
            var authorCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "authors");
            var seriesCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "series");
            var negativeCachePath = Path.Join(repoApiRoot, "config", "cache", "images", "negative");

            var applicationPathService = new Mock<IApplicationPathService>();
            applicationPathService.SetupGet(service => service.ContentRootPath).Returns(repoApiRoot);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "temp")).Returns(tempCachePath);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "library")).Returns(libraryCachePath);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "authors")).Returns(authorCachePath);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "series")).Returns(seriesCachePath);
            applicationPathService.Setup(service => service.ResolveFromConfig("cache", "images", "negative")).Returns(negativeCachePath);

            var service = new ImageCacheService(
                Mock.Of<ILogger<ImageCacheService>>(),
                new HttpClient(),
                applicationPathService.Object);

            return new CacheLayout(
                service,
                repoApiRoot,
                tempCachePath,
                libraryCachePath,
                authorCachePath,
                seriesCachePath,
                negativeCachePath);
        }
    }
}
