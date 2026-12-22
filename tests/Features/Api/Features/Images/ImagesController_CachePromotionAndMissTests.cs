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
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Images
{
    [Trait("Area", "Images")]
    [Trait("Name", "ImagesController_CachePromotionAndMissTests")]
    public class ImagesController_CachePromotionAndMissTests
    {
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
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier)).ReturnsAsync(false);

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
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>()), Times.Never);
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
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier)).ReturnsAsync(false);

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
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_WhenRecentMissIsCached_ReturnsPlaceholderWithoutProviderLookups()
        {
            // Given
            var identifier = "B0MISSING1";
            var tempRoot = CreateTempRoot("negative_cache_hit");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier)).ReturnsAsync(true);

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
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>()), Times.Never);
        }

        [Fact]
        public async Task GetImage_WhenLookupFindsNoImage_RecordsMissingMarker()
        {
            // Given
            var identifier = "B0MISSING2";
            var tempRoot = CreateTempRoot("negative_cache_write");

            var mockImageCache = new Mock<IImageCacheService>();
            mockImageCache.Setup(m => m.GetCachedImagePathAsync(identifier)).ReturnsAsync((string?)null);
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier)).ReturnsAsync(false);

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
            mockImageCache.Verify(m => m.MarkMissingAsync(identifier), Times.Once);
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
            mockImageCache.Setup(m => m.IsKnownMissingAsync(identifier)).ReturnsAsync(false);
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
            mockImageCache.Verify(m => m.MarkMissingAsync(It.IsAny<string>()), Times.Never);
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
