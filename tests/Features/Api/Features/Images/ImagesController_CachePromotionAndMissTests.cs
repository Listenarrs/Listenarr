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
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Images
{
    [Trait("Area", "Images")]
    [Trait("Category", "Images")]
    [Trait("Name", "ImagesController_CachePromotionAndMissTests")]
    public class ImagesController_CachePromotionAndMissTests : BaseTests
    {
        [Theory]
        [InlineData("audible", 503)]
        [InlineData("audible", 429)]
        [InlineData("audible", 0)]
        [InlineData("audible", 404)]
        [InlineData("audible", 410)]
        [InlineData("audnexus", 503)]
        [InlineData("audnexus", 429)]
        [InlineData("audnexus", 0)]
        [InlineData("audnexus", 404)]
        [InlineData("audnexus", 410)]
        public async Task GetImage_ProviderHttpOutcome_OnlyCachesDefinitiveMiss(string provider, int statusCode)
        {
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            using var providerClient = new HttpClient(new StubImageHttpMessageHandler(_ =>
                statusCode == 0 ? throw new HttpRequestException("Synthetic connection failure")
                    : new HttpResponseMessage((HttpStatusCode)statusCode)));
            const string identifier = "B0RETRY003";
            var metadata = new Mock<IAudiobookMetadataService>();
            using var audibleClient = new HttpClient();
            var audible = new Mock<AudibleService>(audibleClient, Mock.Of<ILogger<AudibleService>>());
            audible.Setup(a => a.LookupAuthorAsync(identifier, It.IsAny<string>())).ReturnsAsync((AuthorLookupItem?)null);
            IAudnexusService audnexus = Mock.Of<IAudnexusService>();
            if (provider == "audible")
            {
                var realAudible = new AudibleService(providerClient, Mock.Of<ILogger<AudibleService>>());
                metadata.Setup(m => m.GetAudibleMetadataAsync(identifier, "us", true))
                    .Returns(() => realAudible.GetBookMetadataAsync(identifier));
            }
            else
            {
                audnexus = new AudnexusService(providerClient, Mock.Of<ILogger<AudnexusService>>());
            }

            var controller = CreateController(layout.Service, metadata.Object, audible.Object, audnexus,
                Mock.Of<IAudiobookRepository>(), layout.RepoApiRoot);
            await controller.GetImage(identifier);

            var definitiveMiss = statusCode is 404 or 410;
            Assert.Equal(definitiveMiss, await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Equal(definitiveMiss ? 1 : 0, Directory.GetFiles(layout.NegativeCachePath).Length);
        }

        [Theory]
        [InlineData("text/html")]
        [InlineData("image/gif")]
        public async Task GetImage_Invalid2xxImage_DoesNotCacheMissing_AndRetriesOnNextRequest(string mediaType)
        {
            var requestNumber = 0;
            using var layout = new ImageCacheTestLayout(_ =>
            {
                requestNumber++;
                if (requestNumber == 1)
                {
                    return mediaType == "text/html"
                        ? ImageCacheTestLayout.CreateImageResponse(
                            mediaType: mediaType,
                            bytes: System.Text.Encoding.UTF8.GetBytes("<html></html>"))
                        : ImageCacheTestLayout.CreateImageResponse(
                            mediaType: mediaType,
                            bytes: new byte[16]);
                }

                return ImageCacheTestLayout.CreateImageResponse();
            });
            const string identifier = "B0BADIMG01";
            const string imageUrl = "https://93.184.216.34/cover.jpg";
            var metadata = new Mock<IAudiobookMetadataService>();
            metadata.Setup(m => m.GetAudibleMetadataAsync(identifier, "us", true))
                .ReturnsAsync(new AudibleBookResponse
                {
                    Asin = identifier,
                    Title = "Invalid Cover",
                    ImageUrl = imageUrl
                });
            using var audibleHttpClient = new HttpClient();
            var audible = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(
                layout.Service,
                metadata.Object,
                audible.Object,
                Mock.Of<IAudnexusService>(),
                Mock.Of<IAudiobookRepository>(),
                layout.RepoApiRoot);

            await controller.GetImage(identifier);

            Assert.False(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Empty(Directory.GetFiles(layout.NegativeCachePath));
            Assert.Equal(1, layout.HttpRequestCount);

            var secondResult = await controller.GetImage(identifier);

            var fileResult = Assert.IsType<PhysicalFileResult>(secondResult);
            Assert.Equal("image/jpeg", fileResult.ContentType);
            Assert.Equal(2, layout.HttpRequestCount);
            Assert.False(await layout.Service.IsKnownMissingAsync(identifier, "us"));
        }

        [Fact]
        public async Task GetImage_ConcurrentLookups_KeepProviderFailuresIsolated()
        {
            using var layout = new ImageCacheTestLayout();
            var bothLookupsStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var started = 0;
            var metadata = new Mock<IAudiobookMetadataService>();
            metadata.Setup(m => m.GetAudibleMetadataAsync(It.IsAny<string>(), "us", true))
                .Returns(async (string identifier, string region, bool cache) =>
                {
                    if (Interlocked.Increment(ref started) == 2) bothLookupsStarted.SetResult();
                    await bothLookupsStarted.Task;
                    if (identifier == "B0FAIL0001")
                    {
                        MetadataLookupFailureScope.ReportFailure();
                    }
                    return (AudibleBookResponse?)null;
                });
            using var audibleClient = new HttpClient();
            var audible = new Mock<AudibleService>(audibleClient, Mock.Of<ILogger<AudibleService>>());
            audible.Setup(a => a.LookupAuthorAsync(It.IsAny<string>(), It.IsAny<string>())).ReturnsAsync((AuthorLookupItem?)null);
            ImagesController NewController() => CreateController(layout.Service, metadata.Object, audible.Object,
                Mock.Of<IAudnexusService>(), Mock.Of<IAudiobookRepository>(), layout.RepoApiRoot);

            await Task.WhenAll(NewController().GetImage("B0FAIL0001"), NewController().GetImage("B0MISS0001"));

            Assert.False(await layout.Service.IsKnownMissingAsync("B0FAIL0001", "us"));
            Assert.True(await layout.Service.IsKnownMissingAsync("B0MISS0001", "us"));
        }

        [Theory]
        [InlineData("primary")]
        [InlineData("audnexus")]
        [InlineData("envelope")]
        [InlineData("author")]
        public async Task GetImage_ProviderFailure_DoesNotPreventRetry(string failingProvider)
        {
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            const string identifier = "B0RETRY001";
            var metadata = new Mock<IAudiobookMetadataService>();
            var audnexus = new Mock<IAudnexusService>();
            using var audibleClient = new HttpClient();
            var audible = new Mock<AudibleService>(audibleClient, Mock.Of<ILogger<AudibleService>>());
            audible.Setup(a => a.LookupAuthorAsync(identifier, It.IsAny<string>())).ReturnsAsync((AuthorLookupItem?)null);
            var outage = new HttpRequestException("Synthetic provider outage");
            switch (failingProvider)
            {
                case "primary":
                    metadata.Setup(m => m.GetAudibleMetadataAsync(identifier, "us", true)).ThrowsAsync(outage);
                    break;
                case "audnexus":
                    audnexus.Setup(a => a.GetBookMetadataAsync(identifier, "us", true, false)).ThrowsAsync(outage);
                    break;
                case "envelope":
                    metadata.Setup(m => m.GetMetadataAsync(identifier, "us", true)).ThrowsAsync(outage);
                    break;
                case "author":
                    audible.Setup(a => a.LookupAuthorAsync(identifier, "us")).ThrowsAsync(outage);
                    break;
            }

            var controller = CreateController(layout.Service, metadata.Object, audible.Object, audnexus.Object,
                Mock.Of<IAudiobookRepository>(), layout.RepoApiRoot);
            await controller.GetImage(identifier);

            Assert.False(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Empty(Directory.GetFiles(layout.NegativeCachePath));

            metadata.Setup(m => m.GetAudibleMetadataAsync(identifier, "us", true))
                .ReturnsAsync(new AudibleBookResponse { ImageUrl = "https://93.184.216.34/recovered.png" });
            audnexus.Setup(a => a.GetBookMetadataAsync(identifier, "us", true, false)).ReturnsAsync((AudnexusBookResponse?)null);
            metadata.Setup(m => m.GetMetadataAsync(identifier, "us", true)).ReturnsAsync((AudiobookMetadataEnvelope?)null);

            var result = Assert.IsType<PhysicalFileResult>(await controller.GetImage(identifier));
            Assert.Equal("image/jpeg", result.ContentType);
            Assert.Equal(1, layout.HttpRequestCount);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task GetImage_CdnFailure_DoesNotPreventRetry(bool transportFailure)
        {
            var recovered = false;
            using var layout = new ImageCacheTestLayout(_ =>
            {
                if (!recovered && transportFailure) throw new HttpRequestException("Synthetic CDN outage");
                return ImageCacheTestLayout.CreateImageResponse(recovered ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable);
            });
            const string identifier = "B0RETRY002";
            var metadata = new Mock<IAudiobookMetadataService>();
            metadata.Setup(m => m.GetAudibleMetadataAsync(identifier, "us", true))
                .ReturnsAsync(new AudibleBookResponse { ImageUrl = "https://93.184.216.34/cover.jpg" });
            using var audibleClient = new HttpClient();
            var audible = new Mock<AudibleService>(audibleClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(layout.Service, metadata.Object, audible.Object, Mock.Of<IAudnexusService>(),
                Mock.Of<IAudiobookRepository>(), layout.RepoApiRoot);

            await controller.GetImage(identifier);
            Assert.False(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Empty(Directory.GetFiles(layout.NegativeCachePath));
            recovered = true;

            Assert.Equal("image/jpeg", Assert.IsType<PhysicalFileResult>(await controller.GetImage(identifier)).ContentType);
            Assert.Equal(2, layout.HttpRequestCount);
        }

        [Fact]
        public async Task GetImage_CdnNotFound_CachesMissOnlyInRequestedRegion()
        {
            using var layout = new ImageCacheTestLayout();
            const string identifier = "B0CDNMISS1";
            var metadata = new Mock<IAudiobookMetadataService>();
            metadata.Setup(m => m.GetAudibleMetadataAsync(identifier, It.IsAny<string>(), true))
                .ReturnsAsync(new AudibleBookResponse { ImageUrl = "https://93.184.216.34/missing.jpg" });
            using var audibleClient = new HttpClient();
            var audible = new Mock<AudibleService>(audibleClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(layout.Service, metadata.Object, audible.Object, Mock.Of<IAudnexusService>(),
                Mock.Of<IAudiobookRepository>(), layout.RepoApiRoot);

            await controller.GetImage(identifier);
            await controller.GetImage(identifier);
            Assert.True(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Equal(1, layout.HttpRequestCount);

            controller.Request.QueryString = new QueryString("?region=uk");
            await controller.GetImage(identifier);
            Assert.True(await layout.Service.IsKnownMissingAsync(identifier, "uk"));
            Assert.Equal(2, layout.HttpRequestCount);
        }

        [Fact]
        public async Task GetImage_RegionalMiss_DoesNotPreventOtherRegionLookup()
        {
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            const string identifier = "B0REGION01";
            var metadata = new Mock<IAudiobookMetadataService>();
            metadata.Setup(m => m.GetAudibleMetadataAsync(identifier, "uk", true))
                .ReturnsAsync(new AudibleBookResponse { ImageUrl = "https://93.184.216.34/uk.jpg" });
            using var audibleClient = new HttpClient();
            var audible = new Mock<AudibleService>(audibleClient, Mock.Of<ILogger<AudibleService>>());
            audible.Setup(a => a.LookupAuthorAsync(identifier, It.IsAny<string>())).ReturnsAsync((AuthorLookupItem?)null);
            var controller = CreateController(layout.Service, metadata.Object, audible.Object, Mock.Of<IAudnexusService>(),
                Mock.Of<IAudiobookRepository>(), layout.RepoApiRoot);

            await controller.GetImage(identifier);
            Assert.True(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            await controller.GetImage(identifier);
            metadata.Verify(m => m.GetAudibleMetadataAsync(identifier, "us", true), Times.Once);

            controller.Request.QueryString = new QueryString("?region=uk");
            Assert.Equal("image/jpeg", Assert.IsType<PhysicalFileResult>(await controller.GetImage(identifier)).ContentType);
            metadata.Verify(m => m.GetAudibleMetadataAsync(identifier, "uk", true), Times.Once);
            Assert.False(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Empty(Directory.GetFiles(layout.NegativeCachePath));
        }

        [Fact]
        public async Task GetImage_LazyBookCoverLookup_MovesCoverToLibraryStorageInSameRequest()
        {
            // Given
            var identifier = "B0LAZYCOV1";
            var tempRelative = $"config/cache/images/temp/{identifier}.jpg";
            var libraryRelative = $"config/cache/images/library/{identifier}.jpg";
            var imageUrl = "https://audnexus.covers/lazy-cover.jpg";

            var tempRoot = CreateTempRoot("lazy_book_cover");
            var libraryFullPath = Path.Join(tempRoot, libraryRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(libraryFullPath)!);
            File.WriteAllText(libraryFullPath, "library image data");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier))
                .ReturnsAsync((string?)null)
                .ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToLibraryStorageAsync(identifier, null)).ReturnsAsync(libraryRelative);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier, "us")).ReturnsAsync(false);

            var mockMetadata = new Mock<IAudiobookMetadataService>();
            mockMetadata.Setup(m => m.GetAudibleMetadataAsync(identifier, It.IsAny<string>(), It.IsAny<bool>()))
                .ReturnsAsync(new AudibleBookResponse { ImageUrl = imageUrl });

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var audnexusMock = new Mock<IAudnexusService>();

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetByAsinAsync(identifier)).ReturnsAsync(new Audiobook { Asin = identifier });

            var controller = CreateController(mockImageCache.Object, mockMetadata.Object, audibleMock.Object, audnexusMock.Object, mockRepo.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(libraryFullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>()), Times.Once);
            mockImageCache.Verify(m => m.MoveToLibraryStorageAsync(identifier, null), Times.Once);
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_TempImageForKnownAuthor_MovesToAuthorStorage()
        {
            // Given
            var identifier = "B00AUTHOR9";
            var tempRelative = $"config/cache/images/temp/{identifier}.jpg";
            var authorRelative = $"config/cache/images/authors/{identifier}.jpg";

            var tempRoot = CreateTempRoot("known_author_promotion");
            var authorFullPath = Path.Join(tempRoot, authorRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(authorFullPath)!);
            File.WriteAllText(authorFullPath, "author image data");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToAuthorLibraryStorageAsync(identifier, null)).ReturnsAsync(authorRelative);

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetCachedAuthorByAsinAsync(identifier, "us"))
                .ReturnsAsync(new AuthorCacheEntry { AuthorAsin = identifier, AuthorName = "Known Author", Region = "us" });

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, Mock.Of<IAudnexusService>(), mockRepo.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(authorFullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.MoveToAuthorLibraryStorageAsync(identifier, null), Times.Once);
            mockImageCache.Verify(m => m.MoveToLibraryStorageAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
            mockImageCache.Verify(m => m.MoveToSeriesLibraryStorageAsync(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<bool>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_TempImageForKnownSeries_MovesToSeriesStorage()
        {
            // Given
            var identifier = "SERIES123";
            var tempRelative = $"config/cache/images/temp/{identifier}.jpg";
            var seriesRelative = $"config/cache/images/series/{identifier}.jpg";

            var tempRoot = CreateTempRoot("known_series_promotion");
            var seriesFullPath = Path.Join(tempRoot, seriesRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(seriesFullPath)!);
            File.WriteAllText(seriesFullPath, "series image data");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToSeriesLibraryStorageAsync(identifier, null)).ReturnsAsync(seriesRelative);

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetCachedSeriesByNameAsync(identifier, "us"))
                .ReturnsAsync(new SeriesCacheEntry { SeriesAsin = identifier, SeriesName = identifier, Region = "us" });

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, Mock.Of<IAudnexusService>(), mockRepo.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(seriesFullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.MoveToSeriesLibraryStorageAsync(identifier, null), Times.Once);
            mockImageCache.Verify(m => m.MoveToLibraryStorageAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
            mockImageCache.Verify(m => m.MoveToAuthorLibraryStorageAsync(It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<bool>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_LazyAuthorLookupForUnknownAuthorAsin_PromotesToAuthorStorageInSameRequest()
        {
            // Given
            var identifier = "B00AUTHOR7";
            var tempRelative = $"config/cache/images/temp/{identifier}.jpg";
            var authorRelative = $"config/cache/images/authors/{identifier}.jpg";
            var imageUrl = "https://audnexus.covers/author-by-asin.jpg";

            var tempRoot = CreateTempRoot("lazy_author_promotion");
            var authorFullPath = Path.Join(tempRoot, authorRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(authorFullPath)!);
            File.WriteAllText(authorFullPath, "author image data");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.SetupSequence(m => m.GetCachedImagePathAsync(identifier))
                .ReturnsAsync((string?)null)
                .ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>())).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToAuthorLibraryStorageAsync(identifier, null)).ReturnsAsync(authorRelative);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier, "us")).ReturnsAsync(false);

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());

            var audnexusMock = new Mock<IAudnexusService>();
            audnexusMock.Setup(a => a.GetAuthorAsync(identifier, It.IsAny<string>(), It.IsAny<bool>()))
                .ReturnsAsync(new AudnexusAuthorResponse { Asin = identifier, Name = "Unknown Author", Image = imageUrl });

            var controller = CreateController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, audnexusMock.Object, Mock.Of<IAudiobookRepository>(), tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(authorFullPath, fileResult.FileName);
            audnexusMock.Verify(a => a.GetAuthorAsync(identifier, It.IsAny<string>(), It.IsAny<bool>()), Times.Once);
            mockImageCache.Verify(m => m.MoveToAuthorLibraryStorageAsync(identifier, null), Times.Once);
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_WhenRecentMissIsCached_ReturnsPlaceholderWithoutProviderLookups()
        {
            // Given
            var identifier = "B0MISSING1";
            var tempRoot = CreateTempRoot("negative_cache_hit");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier, "us")).ReturnsAsync(true);

            var metadataMock = new Mock<IAudiobookMetadataService>();
            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var audnexusMock = new Mock<IAudnexusService>();
            var repoMock = new Mock<IAudiobookRepository>();

            var controller = CreateController(mockImageCache.Object, metadataMock.Object, audibleMock.Object, audnexusMock.Object, repoMock.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            Assert.True(
                result is PhysicalFileResult physical && physical.FileName.EndsWith("placeholder.svg", StringComparison.OrdinalIgnoreCase)
                || result is RedirectResult redirect && redirect.Url == "/placeholder.svg",
                $"Expected placeholder response, got {result.GetType().Name}");
            metadataMock.Verify(m => m.GetAudibleMetadataAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()), Times.Never);
            metadataMock.Verify(m => m.GetMetadataAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()), Times.Never);
            audibleMock.Verify(a => a.LookupAuthorAsync(It.IsAny<string>(), It.IsAny<string>()), Times.Never);
            audnexusMock.Verify(a => a.GetBookMetadataAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<bool>()), Times.Never);
            audnexusMock.Verify(a => a.GetAuthorAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()), Times.Never);
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_WhenLookupFindsNoImage_RecordsMissingMarker()
        {
            // Given
            var identifier = "B0MISSING2";
            var tempRoot = CreateTempRoot("negative_cache_write");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier, "us")).ReturnsAsync(false);

            var metadataMock = new Mock<IAudiobookMetadataService>();
            metadataMock.Setup(m => m.GetAudibleMetadataAsync(identifier, It.IsAny<string>(), It.IsAny<bool>()))
                .ReturnsAsync((AudibleBookResponse?)null);
            metadataMock.Setup(m => m.GetMetadataAsync(identifier, It.IsAny<string>(), It.IsAny<bool>()))
                .ReturnsAsync((AudiobookMetadataEnvelope?)null);

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            audibleMock.Setup(a => a.LookupAuthorAsync(identifier, It.IsAny<string>()))
                .ReturnsAsync((AuthorLookupItem?)null);

            var audnexusMock = new Mock<IAudnexusService>();
            audnexusMock.Setup(a => a.GetBookMetadataAsync(identifier, It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<bool>()))
                .ReturnsAsync((AudnexusBookResponse?)null);
            audnexusMock.Setup(a => a.GetAuthorAsync(identifier, It.IsAny<string>(), It.IsAny<bool>()))
                .ReturnsAsync((AudnexusAuthorResponse?)null);
            audnexusMock.Setup(a => a.SearchAuthorsAsync(identifier, It.IsAny<string>()))
                .ReturnsAsync(new List<AudnexusAuthorSearchResult>());

            var repoMock = new Mock<IAudiobookRepository>();
            repoMock.Setup(r => r.GetByAsinAsync(identifier)).ReturnsAsync((Audiobook?)null);
            repoMock.Setup(r => r.GetAuthorAsinByNameAsync(identifier)).ReturnsAsync((string?)null);

            var controller = CreateController(mockImageCache.Object, metadataMock.Object, audibleMock.Object, audnexusMock.Object, repoMock.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            Assert.True(
                result is PhysicalFileResult physical && physical.FileName.EndsWith("placeholder.svg", StringComparison.OrdinalIgnoreCase)
                || result is RedirectResult redirect && redirect.Url == "/placeholder.svg",
                $"Expected placeholder response, got {result.GetType().Name}");
            mockImageCache.Verify(m => m.MarkMissingAsync(identifier, "us"), Times.Once);
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_TempImageForKnownLibraryBookByIsbn_MovesToLibraryStorage()
        {
            // Given
            var identifier = "9780000000002";
            var tempRelative = $"config/cache/images/temp/{identifier}.jpg";
            var libraryRelative = $"config/cache/images/library/{identifier}.jpg";

            var tempRoot = CreateTempRoot("isbn_promotion");
            var libraryFullPath = Path.Join(tempRoot, libraryRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(libraryFullPath)!);
            File.WriteAllText(libraryFullPath, "library image data");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToLibraryStorageAsync(identifier, null)).ReturnsAsync(libraryRelative);

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetByIsbnAsync(identifier)).ReturnsAsync(new Audiobook { Title = "ISBN Book", Isbn = new List<string> { identifier } });

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, Mock.Of<IAudnexusService>(), mockRepo.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(libraryFullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.MoveToLibraryStorageAsync(identifier, null), Times.Once);
        }

        [Fact]
        public async Task GetImage_TempImageForAliasCover_MovesAliasFileToLibraryStorage()
        {
            // Given
            var identifier = "B0NEWASIN1";
            var aliasIdentifier = "B0OLDASIN1";
            var tempRelative = $"config/cache/images/temp/{aliasIdentifier}.jpg";
            var libraryRelative = $"config/cache/images/library/{aliasIdentifier}.jpg";

            var tempRoot = CreateTempRoot("alias_promotion");
            var libraryFullPath = Path.Join(tempRoot, libraryRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(libraryFullPath)!);
            File.WriteAllText(libraryFullPath, "library image data");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToLibraryStorageAsync(identifier, null)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.MoveToLibraryStorageAsync(aliasIdentifier, null)).ReturnsAsync(libraryRelative);

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetByAsinAsync(identifier)).ReturnsAsync(new Audiobook { Asin = identifier });

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, Mock.Of<IAudnexusService>(), mockRepo.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(libraryFullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.MoveToLibraryStorageAsync(aliasIdentifier, null), Times.Once);
        }

        [Fact]
        public async Task GetImage_StoredAuthorAsinTempImage_PromotesUsingStoredAsin()
        {
            // Given
            const string identifier = "Jane Doe";
            const string authorAsin = "B00AUTHOR2";
            var tempRelative = $"config/cache/images/temp/{authorAsin}.jpg";
            var authorRelative = $"config/cache/images/authors/{authorAsin}.jpg";

            var tempRoot = CreateTempRoot("stored_author_asin_promotion");
            var authorFullPath = Path.Join(tempRoot, authorRelative);
            Directory.CreateDirectory(Path.GetDirectoryName(authorFullPath)!);
            File.WriteAllText(authorFullPath, "author image data");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier, "us")).ReturnsAsync(false);
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(authorAsin)).ReturnsAsync(tempRelative);
            mockImageCache.Setup(m => m.MoveToAuthorLibraryStorageAsync(authorAsin, null, false)).ReturnsAsync(authorRelative);

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetAuthorAsinByNameAsync(identifier)).ReturnsAsync(authorAsin);

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(mockImageCache.Object, Mock.Of<IAudiobookMetadataService>(), audibleMock.Object, Mock.Of<IAudnexusService>(), mockRepo.Object, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(authorFullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.MoveToAuthorLibraryStorageAsync(authorAsin, null, false), Times.Once);
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
        }

        [Theory]
        [InlineData("?v=abc-4", "private, max-age=604800")]
        [InlineData("", "private, no-cache")]
        public async Task GetImage_CacheControl_DependsOnVersionToken(string queryString, string expectedCacheControl)
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            const string identifier = "B0CACHE001";
            var libraryImage = Path.Join(layout.LibraryCachePath, $"{identifier}.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(libraryImage)!);
            await File.WriteAllBytesAsync(libraryImage, new byte[] { 1, 2, 3, 4 });

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(
                layout.Service,
                Mock.Of<IAudiobookMetadataService>(),
                audibleMock.Object,
                Mock.Of<IAudnexusService>(),
                Mock.Of<IAudiobookRepository>(),
                layout.RepoApiRoot);
            controller.Request.QueryString = new QueryString(queryString);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(expectedCacheControl, controller.Response.Headers.CacheControl.ToString());
        }

        [Fact]
        public async Task DeleteImage_RemovesCachedImageAndClearsMissingMarker()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            var identifier = "AUTHOR123";
            var authorImage = Path.Join(layout.AuthorCachePath, $"{identifier}.jpg");
            Directory.CreateDirectory(Path.GetDirectoryName(authorImage)!);
            await File.WriteAllBytesAsync(authorImage, new byte[] { 1, 2, 3, 4 });
            await layout.Service.MarkMissingAsync(identifier);

            using var audibleHttpClient = new HttpClient();
            var audibleMock = new Mock<AudibleService>(audibleHttpClient, Mock.Of<ILogger<AudibleService>>());
            var controller = CreateController(
                layout.Service,
                Mock.Of<IAudiobookMetadataService>(),
                audibleMock.Object,
                Mock.Of<IAudnexusService>(),
                Mock.Of<IAudiobookRepository>(),
                layout.RepoApiRoot);

            // When
            var result = await controller.DeleteImage(identifier);

            // Then
            Assert.IsType<OkObjectResult>(result);
            Assert.False(File.Exists(authorImage));
            Assert.False(await layout.Service.IsKnownMissingAsync(identifier));
        }

        private static string CreateTempRoot(string scenario)
        {
            var path = Path.Join(Path.GetTempPath(), $"listenarr_test_contentroot_{scenario}_{Guid.NewGuid():N}");
            Directory.CreateDirectory(path);
            return path;
        }

        private static ImagesController CreateController(
            IImageCacheService imageCache,
            IAudiobookMetadataService metadataService,
            AudibleService audibleService,
            IAudnexusService audnexusService,
            IAudiobookRepository repository,
            string contentRootPath)
        {
            var mockPathService = new Mock<IApplicationPathService>();
            mockPathService.SetupGet(p => p.ContentRootPath).Returns(contentRootPath);

            var controller = new ImagesController(
                imageCache,
                metadataService,
                audibleService,
                audnexusService,
                repository,
                Mock.Of<ILogger<ImagesController>>(),
                mockPathService.Object,
                new LocalFileSystem());

            controller.ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext()
            };

            return controller;
        }
    }
}
