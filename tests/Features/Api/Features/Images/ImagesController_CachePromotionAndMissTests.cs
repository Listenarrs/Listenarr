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
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;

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
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            using var providerHandler = new StubImageHttpMessageHandler(request =>
            {
                var isAudnexus = request.RequestUri!.Host.Contains("audnex.us", StringComparison.OrdinalIgnoreCase);
                var isSelectedProvider = provider == "audnexus" ? isAudnexus : !isAudnexus;
                if (!isSelectedProvider)
                {
                    return new HttpResponseMessage(HttpStatusCode.NotFound);
                }

                if (statusCode == 0)
                {
                    throw new HttpRequestException("Synthetic connection failure");
                }

                return new HttpResponseMessage((HttpStatusCode)statusCode);
            });
            using var audibleHttpClient = new HttpClient(providerHandler, disposeHandler: false);
            using var audnexusHttpClient = new HttpClient(providerHandler, disposeHandler: false);
            const string identifier = "B0RETRY003";
            var audible = new AudibleService(audibleHttpClient, NullLogger<AudibleService>.Instance);
            var audnexus = new AudnexusService(audnexusHttpClient, NullLogger<AudnexusService>.Instance);
            var metadata = new AudiobookMetadataService(
                new TestMetadataSearchService(), audible, audnexus, NullLogger<AudiobookMetadataService>.Instance);
            var controller = CreateController(
                layout.Service, metadata, audible, audnexus, _audiobookRepository, layout.RepoApiRoot);

            // When
            await controller.GetImage(identifier);

            // Then
            var definitiveMiss = statusCode is 404 or 410;
            Assert.Equal(definitiveMiss, await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Equal(definitiveMiss ? 1 : 0, Directory.GetFiles(layout.NegativeCachePath).Length);
        }

        [Theory]
        [InlineData("text/html")]
        [InlineData("image/gif")]
        public async Task GetImage_Invalid2xxImage_DoesNotCacheMissing_AndRetriesOnNextRequest(string mediaType)
        {
            // Given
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
            var controller = CreateProviderController(layout.Service, _audiobookRepository, layout.RepoApiRoot);

            // When
            await controller.GetImage(identifier);

            // Then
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
            // Given
            using var layout = new ImageCacheTestLayout();
            using var providerHandler = new ConcurrentProviderFailureHandler();
            using var audibleHttpClient = new HttpClient(providerHandler, disposeHandler: false);
            using var audnexusHttpClient = new HttpClient(providerHandler, disposeHandler: false);
            var audible = new AudibleService(audibleHttpClient, NullLogger<AudibleService>.Instance);
            var audnexus = new AudnexusService(audnexusHttpClient, NullLogger<AudnexusService>.Instance);
            var metadata = new AudiobookMetadataService(
                new TestMetadataSearchService(), audible, audnexus, NullLogger<AudiobookMetadataService>.Instance);
            var repository = Mock.Of<IAudiobookRepository>();
            ImagesController NewController() => CreateController(
                layout.Service, metadata, audible, audnexus, repository, layout.RepoApiRoot);

            // When
            await Task.WhenAll(NewController().GetImage("B0FAIL0001"), NewController().GetImage("B0MISS0001"));

            // Then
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
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            const string identifier = "B0RETRY001";
            var outage = new HttpRequestException("Synthetic provider outage");
            using var providerHandler = new StubImageHttpMessageHandler(request =>
            {
                var uri = request.RequestUri!;
                var isAudnexus = uri.Host.Contains("audnex.us", StringComparison.OrdinalIgnoreCase);
                if (failingProvider == "primary" && !isAudnexus)
                {
                    throw outage;
                }

                if (failingProvider == "audnexus" && isAudnexus)
                {
                    throw outage;
                }

                if (failingProvider == "author" && !isAudnexus &&
                    uri.Query.Contains("author=", StringComparison.OrdinalIgnoreCase))
                {
                    throw outage;
                }

                return new HttpResponseMessage(HttpStatusCode.NotFound);
            });
            using var audibleHttpClient = new HttpClient(providerHandler, disposeHandler: false);
            using var audnexusHttpClient = new HttpClient(providerHandler, disposeHandler: false);
            var audible = new AudibleService(audibleHttpClient, NullLogger<AudibleService>.Instance);
            var audnexus = new AudnexusService(audnexusHttpClient, NullLogger<AudnexusService>.Instance);
            var metadata = new AudiobookMetadataService(
                new TestMetadataSearchService(throwOnGetEnabledSources: failingProvider == "envelope"),
                audible,
                audnexus,
                NullLogger<AudiobookMetadataService>.Instance);
            var controller = CreateController(
                layout.Service, metadata, audible, audnexus, _audiobookRepository, layout.RepoApiRoot);

            // When
            await controller.GetImage(identifier);

            // Then
            Assert.False(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Empty(Directory.GetFiles(layout.NegativeCachePath));

            // When the provider recovers
            var recoveredController = CreateProviderController(layout.Service, _audiobookRepository, layout.RepoApiRoot);
            var result = Assert.IsType<PhysicalFileResult>(await recoveredController.GetImage(identifier));

            // Then
            Assert.Equal("image/jpeg", result.ContentType);
            Assert.Equal(1, layout.HttpRequestCount);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task GetImage_CdnFailure_DoesNotPreventRetry(bool transportFailure)
        {
            // Given
            var recovered = false;
            using var layout = new ImageCacheTestLayout(_ =>
            {
                if (!recovered && transportFailure) throw new HttpRequestException("Synthetic CDN outage");
                return ImageCacheTestLayout.CreateImageResponse(recovered ? HttpStatusCode.OK : HttpStatusCode.ServiceUnavailable);
            });
            const string identifier = "B0RETRY002";
            var controller = CreateProviderController(layout.Service, _audiobookRepository, layout.RepoApiRoot);

            // When
            await controller.GetImage(identifier);

            // Then
            Assert.False(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Empty(Directory.GetFiles(layout.NegativeCachePath));
            recovered = true;

            Assert.Equal("image/jpeg", Assert.IsType<PhysicalFileResult>(await controller.GetImage(identifier)).ContentType);
            Assert.Equal(2, layout.HttpRequestCount);
        }

        [Fact]
        public async Task GetImage_CdnNotFound_CachesMissOnlyInRequestedRegion()
        {
            // Given
            using var layout = new ImageCacheTestLayout();
            const string identifier = "B0CDNMISS1";
            var controller = CreateProviderController(layout.Service, _audiobookRepository, layout.RepoApiRoot);

            // When
            await controller.GetImage(identifier);
            await controller.GetImage(identifier);

            // Then
            Assert.True(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            Assert.Equal(1, layout.HttpRequestCount);

            // When the requested region changes
            controller.Request.QueryString = new QueryString("?region=uk");
            await controller.GetImage(identifier);

            // Then
            Assert.True(await layout.Service.IsKnownMissingAsync(identifier, "uk"));
            Assert.Equal(2, layout.HttpRequestCount);
        }

        [Fact]
        public async Task GetImage_RegionalMiss_DoesNotPreventOtherRegionLookup()
        {
            // Given
            using var layout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            const string identifier = "B0REGION01";
            var controller = CreateProviderController(layout.Service, _audiobookRepository, layout.RepoApiRoot);

            // When the region has no provider fixture
            await controller.GetImage(identifier);

            // Then a miss is cached for that region
            Assert.True(await layout.Service.IsKnownMissingAsync(identifier, "us"));
            await controller.GetImage(identifier);
            Assert.Equal(0, layout.HttpRequestCount);

            // When the same identifier is requested from a region with a fixture
            controller.Request.QueryString = new QueryString("?region=uk");
            var result = await controller.GetImage(identifier);

            // Then the image is served and the miss marker is cleared
            Assert.Equal("image/jpeg", Assert.IsType<PhysicalFileResult>(result).ContentType);
            Assert.Equal(1, layout.HttpRequestCount);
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

            var mockRepo = new Mock<IAudiobookRepository>();
            mockRepo.Setup(r => r.GetByAsinAsync(identifier))
                .ReturnsAsync(new AudiobookBuilder().WithAsin(identifier).Build());

            var controller = CreateProviderController(mockImageCache.Object, mockRepo.Object, tempRoot);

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
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithAsin(identifier)
                    .WithName("Known Author")
                    .WithRegion("us")
                    .Build());

            var controller = CreateProviderController(mockImageCache.Object, mockRepo.Object, tempRoot);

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
                .ReturnsAsync(new SeriesCacheEntryBuilder()
                    .WithAsin(identifier)
                    .WithName(identifier)
                    .WithRegion("us")
                    .Build());

            var controller = CreateProviderController(mockImageCache.Object, mockRepo.Object, tempRoot);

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

            var controller = CreateProviderController(mockImageCache.Object, _audiobookRepository, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            var fileResult = Assert.IsType<PhysicalFileResult>(result);
            Assert.Equal(authorFullPath, fileResult.FileName);
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(imageUrl, identifier, It.IsAny<bool>()), Times.Once);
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

            var controller = CreateProviderController(mockImageCache.Object, _audiobookRepository, tempRoot);

            // When
            var result = await controller.GetImage(identifier);

            // Then
            Assert.True(
                result is PhysicalFileResult physical && physical.FileName.EndsWith("placeholder.svg", StringComparison.OrdinalIgnoreCase)
                || result is RedirectResult redirect && redirect.Url == "/placeholder.svg",
                $"Expected placeholder response, got {result.GetType().Name}");
            mockImageCache.Verify(m => m.IsKnownMissingAsync(identifier, "us"), Times.Once);
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>(), It.IsAny<string?>()), Times.Never);
            mockImageCache.Verify(m => m.DownloadAndCacheImageAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()), Times.Never);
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

            var controller = CreateProviderController(mockImageCache.Object, _audiobookRepository, tempRoot);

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
            var isbnBook = new AudiobookBuilder().WithTitle("ISBN Book").Build();
            isbnBook.Isbn = new List<string> { identifier };
            mockRepo.Setup(r => r.GetByIsbnAsync(identifier)).ReturnsAsync(isbnBook);

            var controller = CreateProviderController(mockImageCache.Object, mockRepo.Object, tempRoot);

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
            mockRepo.Setup(r => r.GetByAsinAsync(identifier))
                .ReturnsAsync(new AudiobookBuilder().WithAsin(identifier).Build());

            var controller = CreateProviderController(mockImageCache.Object, mockRepo.Object, tempRoot);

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

            var controller = CreateProviderController(mockImageCache.Object, mockRepo.Object, tempRoot);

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

            var controller = CreateProviderController(layout.Service, _audiobookRepository, layout.RepoApiRoot);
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

            var controller = CreateProviderController(layout.Service, _audiobookRepository, layout.RepoApiRoot);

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

        private ImagesController CreateProviderController(
            IImageCacheService imageCache,
            IAudiobookRepository repository,
            string contentRootPath)
        {
            return CreateController(
                imageCache,
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudnexusService>(),
                repository,
                contentRootPath);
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

        private sealed class TestMetadataSearchService : ISearchService
        {
            private readonly bool _throwOnGetEnabledSources;

            public TestMetadataSearchService(bool throwOnGetEnabledSources = false)
            {
                _throwOnGetEnabledSources = throwOnGetEnabledSources;
            }

            public Task<List<ApiConfiguration>> GetEnabledMetadataSourcesAsync() =>
                _throwOnGetEnabledSources
                    ? Task.FromException<List<ApiConfiguration>>(
                        new HttpRequestException("Synthetic provider outage"))
                    : Task.FromResult(new List<ApiConfiguration>());

            public Task<List<SearchResult>> SearchAsync(
                string query,
                string? category = null,
                List<string>? apiIds = null,
                SearchSortBy sortBy = SearchSortBy.Seeders,
                SearchSortDirection sortDirection = SearchSortDirection.Descending,
                bool isAutomaticSearch = false) =>
                Task.FromResult(new List<SearchResult>());

            public Task<List<MetadataSearchResult>> IntelligentSearchAsync(
                string query,
                int candidateLimit = 50,
                int returnLimit = 50,
                string containmentMode = "Relaxed",
                bool requireAuthorAndPublisher = false,
                double fuzzyThreshold = 0.7,
                string region = "us",
                string? language = null,
                CancellationToken ct = default) =>
                Task.FromResult(new List<MetadataSearchResult>());

            public Task<List<SearchResult>> SearchByApiAsync(
                string apiId,
                string query,
                string? category = null) =>
                Task.FromResult(new List<SearchResult>());

            public Task<List<IndexerSearchResult>> SearchIndexerResultsAsync(
                string apiId,
                string query,
                string? category = null,
                SearchRequest? request = null) =>
                Task.FromResult(new List<IndexerSearchResult>());

            public Task<bool> TestApiConnectionAsync(string apiId) =>
                Task.FromResult(false);

            public Task<List<IndexerSearchResult>> SearchIndexersAsync(
                string query,
                string? category = null,
                SearchSortBy sortBy = SearchSortBy.Seeders,
                SearchSortDirection sortDirection = SearchSortDirection.Descending,
                bool isAutomaticSearch = false,
                SearchRequest? request = null) =>
                Task.FromResult(new List<IndexerSearchResult>());
        }

        private sealed class ConcurrentProviderFailureHandler : HttpMessageHandler
        {
            private readonly TaskCompletionSource _bothLookupsStarted =
                new(TaskCreationOptions.RunContinuationsAsynchronously);
            private int _started;

            protected override async Task<HttpResponseMessage> SendAsync(
                HttpRequestMessage request,
                CancellationToken cancellationToken)
            {
                var uri = request.RequestUri!;
                var identifier = uri.AbsolutePath.EndsWith(
                    "/products/B0FAIL0001",
                    StringComparison.OrdinalIgnoreCase)
                    ? "B0FAIL0001"
                    : uri.AbsolutePath.EndsWith(
                        "/products/B0MISS0001",
                        StringComparison.OrdinalIgnoreCase)
                        ? "B0MISS0001"
                        : null;
                if (identifier == null)
                {
                    return new HttpResponseMessage(HttpStatusCode.NotFound);
                }

                if (Interlocked.Increment(ref _started) == 2)
                {
                    _bothLookupsStarted.TrySetResult();
                }

                await _bothLookupsStarted.Task.WaitAsync(cancellationToken);
                return new HttpResponseMessage(identifier == "B0FAIL0001"
                    ? HttpStatusCode.ServiceUnavailable
                    : HttpStatusCode.NotFound);
            }
        }
    }
}
