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
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Metadata
{
    [Trait("Name", "MetadataController_SeriesTests")]
    [Trait("Category", "Metadata")]
    public class MetadataController_SeriesTests : BaseTests
    {
        private MetadataController CreateController(
            IImageCacheService imageCache,
            IMemoryCache memoryCache,
            IAudiobookRepository audiobookRepository,
            ISeriesCatalogService seriesCatalogService)
        {
            return new MetadataController(
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudnexusService>(),
                imageCache,
                memoryCache,
                audiobookRepository,
                Mock.Of<IAsinLookupService>(),
                Mock.Of<IAuthorCatalogService>(),
                seriesCatalogService,
                Mock.Of<ILogger<MetadataController>>());
        }

        [Fact]
        public async Task LookupSeries_UsesPersistedSeriesCache_BeforeAudible()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Mistborn", "us"))
                .ReturnsAsync(new SeriesCacheEntryBuilder()
                    .WithName("Mistborn")
                    .WithAsin("SERIES123")
                    .WithImageUrl("https://example.com/mistborn.jpg")
                    .WithDescription("Persisted series description")
                    .WithCatalogBook("The Final Empire")
                    .Build());

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync("config/cache/images/series/SERIES123.jpg");

            var controller = CreateController(
                imageCache.Object,
                memoryCache,
                audiobookRepository.Object,
                Mock.Of<ISeriesCatalogService>());

            // When
            var result = await controller.LookupSeries("Mistborn", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(ok.Value);

            Assert.Equal("SERIES123", payload.Asin);
            Assert.Equal("Mistborn", payload.Name);
            Assert.Equal("/config/cache/images/series/SERIES123.jpg", payload.CachedPath);
            Assert.Equal("Persisted series description", payload.Description);
            Assert.Equal(1, payload.TotalBooks);
        }

        [Fact]
        public async Task LookupSeries_MemoryCachedResponse_DropsCachedPathAfterImageDeleted()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Mistborn", "us"))
                .ReturnsAsync(new SeriesCacheEntryBuilder()
                    .WithName("Mistborn")
                    .WithAsin("SERIES123")
                    .WithDescription("Persisted series description")
                    .Build());

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync("config/cache/images/series/SERIES123.jpg");

            var controller = CreateController(
                imageCache.Object,
                memoryCache,
                audiobookRepository.Object,
                Mock.Of<ISeriesCatalogService>());

            // When
            var first = await controller.LookupSeries("Mistborn", "us");
            imageCache
                .Setup(service => service.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync((string?)null);
            var second = await controller.LookupSeries("Mistborn", "us");

            // Then
            var firstPayload = Assert.IsType<MetadataController.SeriesLookupResponse>(
                Assert.IsType<OkObjectResult>(first.Result).Value);
            Assert.Equal("/config/cache/images/series/SERIES123.jpg", firstPayload.CachedPath);

            var secondPayload = Assert.IsType<MetadataController.SeriesLookupResponse>(
                Assert.IsType<OkObjectResult>(second.Result).Value);
            Assert.Null(secondPayload.CachedPath);
        }

        [Fact]
        public async Task LookupSeries_RefreshesSeriesImage_FromCatalogAndPersistsIt()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Mistborn", "us"))
                .ReturnsAsync(new SeriesCacheEntryBuilder()
                    .WithName("Mistborn")
                    .WithAsin("SERIES123")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()))
                .ReturnsAsync((SeriesCacheEntry entry) => entry);

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync((string?)null);

            imageCache
                .Setup(service => service.MoveToSeriesLibraryStorageAsync(
                    "SERIES123",
                    "https://example.com/final-empire.jpg",
                    true,
                    true))
                .ReturnsAsync("config/cache/images/series/SERIES123.jpg");

            var catalog = new SeriesCatalogFetchResultBuilder()
                .WithSeries("Mistborn", "SERIES123", "Fresh series description")
                .WithBook(new AudibleSearchResultBuilder()
                    .WithAsin("BOOK1")
                    .WithTitle("The Final Empire")
                    .WithLanguage("english")
                    .WithAuthor("Brandon Sanderson")
                    .WithSeries("Mistborn", "1")
                    .WithImageUrl("https://example.com/final-empire.jpg")
                    .WithNarrator("Narrator Example")
                    .Build())
                .Build();

            seriesCatalogService
                .Setup(service => service.GetCatalogAsync(
                    "Mistborn",
                    "us",
                    250,
                    null,
                    true,
                    It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(catalog);

            var controller = CreateController(
                imageCache.Object,
                memoryCache,
                audiobookRepository.Object,
                seriesCatalogService.Object);

            // When
            var result = await controller.RefreshSeries(new MetadataController.SeriesLookupRefreshRequest
            {
                Name = "Mistborn",
                Region = "us"
            });

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(ok.Value);

            Assert.Equal("/config/cache/images/series/SERIES123.jpg", payload.CachedPath);
            Assert.Equal("https://example.com/final-empire.jpg", payload.Image);
            Assert.Equal("Fresh series description", payload.Description);
            Assert.Equal(1, payload.TotalBooks);

            imageCache.Verify(
                service => service.MoveToSeriesLibraryStorageAsync(
                    "SERIES123",
                    "https://example.com/final-empire.jpg",
                    true,
                    true),
                Times.Once);
            audiobookRepository.Verify(
                repository => repository.UpsertCachedSeriesAsync(It.Is<SeriesCacheEntry>(entry =>
                    entry.SeriesAsin == "SERIES123" &&
                    entry.ImageUrl == "https://example.com/final-empire.jpg" &&
                    entry.Description == "Fresh series description" &&
                    entry.CatalogBooks != null &&
                    entry.CatalogBooks.Count == 1)),
                Times.Once);
        }

        [Fact]
        public async Task GetSeriesBooks_MapsResponse()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var seriesCatalogService = new Mock<ISeriesCatalogService>();

            var catalog = new SeriesCatalogFetchResultBuilder()
                .WithSeries("Mistborn", "SERIES123", "Series description", "mistborn.jpg")
                .WithBook(new AudibleSearchResultBuilder()
                    .WithAsin("BOOK1")
                    .WithTitle("The Final Empire")
                    .WithLanguage("english")
                    .WithAuthor("Brandon Sanderson")
                    .WithSeries("Mistborn", "1")
                    .WithImageUrl("book1.jpg")
                    .WithNarrator("Narrator Example")
                    .Build())
                .Build();

            seriesCatalogService
                .Setup(service => service.GetCatalogAsync(
                    "Mistborn",
                    "us",
                    5,
                    null,
                    false,
                    It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(catalog);

            var controller = CreateController(
                Mock.Of<IImageCacheService>(),
                memoryCache,
                Mock.Of<IAudiobookRepository>(),
                seriesCatalogService.Object);

            // When
            var result = await controller.GetSeriesBooks("Mistborn", "us", 5);

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesCatalogResponse>(ok.Value);

            Assert.Equal("SERIES123", payload.Series.Asin);
            Assert.Equal("Mistborn", payload.Series.Name);
            Assert.Equal("Series description", payload.Series.Description);
            Assert.Single(payload.Books);
            Assert.Equal("The Final Empire", payload.Books[0].Title);
            Assert.Equal("Mistborn", payload.Books[0].Series);
            Assert.Equal("1", payload.Books[0].SeriesNumber);
        }

        [Fact]
        public async Task LookupSeries_SkipsImageDownload_WhenFreshMissingMarkerExists()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            using var imageCacheLayout = new ImageCacheTestLayout();
            await imageCacheLayout.Service.MarkMissingAsync("SERIES123");
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Mistborn", "us"))
                .ReturnsAsync(new SeriesCacheEntryBuilder()
                    .WithName("Mistborn")
                    .WithAsin("SERIES123")
                    .WithImageUrl("https://example.com/mistborn.jpg")
                    .WithDescription("Persisted series description")
                    .WithCatalogBook("The Final Empire")
                    .Build());

            var controller = CreateController(
                imageCacheLayout.Service,
                memoryCache,
                audiobookRepository.Object,
                Mock.Of<ISeriesCatalogService>());

            // When
            var result = await controller.LookupSeries("Mistborn", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(ok.Value);

            Assert.Equal("SERIES123", payload.Asin);
            Assert.Equal("Persisted series description", payload.Description);
            Assert.Equal("https://example.com/mistborn.jpg", payload.Image);
            Assert.Null(payload.CachedPath);
            Assert.Equal(0, imageCacheLayout.HttpRequestCount);
            Assert.True(await imageCacheLayout.Service.IsKnownMissingAsync("SERIES123"));
        }

        [Fact]
        public async Task RefreshSeries_IgnoresFreshMissingMarker_AndCachesRefreshedImage()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            using var imageCacheLayout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            await imageCacheLayout.Service.MarkMissingAsync("SERIESFRESH1");
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Mistborn", "us"))
                .ReturnsAsync(new SeriesCacheEntryBuilder()
                    .WithName("Mistborn")
                    .WithAsin("SERIESFRESH1")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()))
                .ReturnsAsync((SeriesCacheEntry entry) => entry);

            seriesCatalogService
                .Setup(service => service.GetCatalogAsync(
                    "Mistborn",
                    "us",
                    250,
                    null,
                    true,
                    It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync((SeriesCatalogFetchResult?)null);

            var controller = CreateController(
                imageCacheLayout.Service,
                memoryCache,
                audiobookRepository.Object,
                seriesCatalogService.Object);

            // When
            var result = await controller.RefreshSeries(new MetadataController.SeriesLookupRefreshRequest
            {
                Name = "Mistborn",
                Region = "us"
            });

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(ok.Value);

            Assert.Equal("SERIESFRESH1", payload.Asin);
            Assert.Equal("Fresh series description", payload.Description);
            Assert.Equal("https://93.184.216.34/final-empire.jpg", payload.Image);
            Assert.StartsWith("/config/cache/images/series/SERIESFRESH1.jpg?v=", payload.CachedPath);
            Assert.Equal(1, imageCacheLayout.HttpRequestCount);
            Assert.False(await imageCacheLayout.Service.IsKnownMissingAsync("SERIESFRESH1"));
            Assert.True(File.Exists(Path.Join(imageCacheLayout.SeriesCachePath, "SERIESFRESH1.jpg")));
        }
    }
}
