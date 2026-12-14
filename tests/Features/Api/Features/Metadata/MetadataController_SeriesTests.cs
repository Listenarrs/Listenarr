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

namespace Listenarr.Tests.Features.Api.Features.Metadata
{
    public class MetadataController_SeriesTests
    {
        private static readonly HttpClient SharedHttpClient = new();

        [Fact]
        public async Task LookupSeries_UsesPersistedSeriesCache_BeforeAudible()
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var metadataService = new Mock<IAudiobookMetadataService>();
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audnexus = new Mock<IAudnexusService>();
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var asinLookup = new Mock<IAsinLookupService>();
            var authorCatalogService = new Mock<IAuthorCatalogService>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();
            var logger = new Mock<ILogger<MetadataController>>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Mistborn", "us"))
                .ReturnsAsync(new SeriesCacheEntry
                {
                    SeriesName = "Mistborn",
                    SeriesNameNormalized = "mistborn",
                    SeriesAsin = "SERIES123",
                    Region = "us",
                    ImageUrl = "https://example.com/mistborn.jpg",
                    Description = "Persisted series description",
                    CatalogBooks = new List<CachedSeriesCatalogBook>
                    {
                        new() { Title = "The Final Empire" }
                    }
                });

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync("config/cache/images/series/SERIES123.jpg");

            var controller = new MetadataController(
                metadataService.Object,
                audible.Object,
                audnexus.Object,
                imageCache.Object,
                memoryCache,
                audiobookRepository.Object,
                asinLookup.Object,
                authorCatalogService.Object,
                seriesCatalogService.Object,
                logger.Object);

            var result = await controller.LookupSeries("Mistborn", "us");

            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(ok.Value);

            Assert.Equal("SERIES123", payload.Asin);
            Assert.Equal("Mistborn", payload.Name);
            Assert.Equal("/config/cache/images/series/SERIES123.jpg", payload.CachedPath);
            Assert.Equal("Persisted series description", payload.Description);
            Assert.Equal(1, payload.TotalBooks);

            audible.Verify(service => service.LookupSeriesAsync(It.IsAny<string>(), It.IsAny<string>()), Times.Never);
        }

        [Fact]
        public async Task LookupSeries_RefreshesSeriesImage_FromCatalogAndPersistsIt()
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var metadataService = new Mock<IAudiobookMetadataService>();
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audnexus = new Mock<IAudnexusService>();
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var asinLookup = new Mock<IAsinLookupService>();
            var authorCatalogService = new Mock<IAuthorCatalogService>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();
            var logger = new Mock<ILogger<MetadataController>>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Mistborn", "us"))
                .ReturnsAsync(new SeriesCacheEntry
                {
                    SeriesName = "Mistborn",
                    SeriesNameNormalized = "mistborn",
                    SeriesAsin = "SERIES123",
                    Region = "us",
                    ImageUrl = null,
                    Description = null
                });

            audiobookRepository
                .Setup(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()))
                .ReturnsAsync((SeriesCacheEntry entry) => entry);

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("SERIES123"))
                .ReturnsAsync((string?)null);

            imageCache
                .Setup(service => service.MoveToSeriesLibraryStorageAsync("SERIES123", "https://example.com/final-empire.jpg", true))
                .ReturnsAsync("config/cache/images/series/SERIES123.jpg");

            audible
                .Setup(service => service.GetSeriesByAsinAsync("SERIES123", "us"))
                .ReturnsAsync(new SeriesLookupItem
                {
                    Asin = "SERIES123",
                    Name = "Mistborn",
                    Description = "Fresh series description"
                });

            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Mistborn", "us", 250, null, true, "SERIES123", It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResult
                {
                    Series = new SeriesLookupItem
                    {
                        Asin = "SERIES123",
                        Name = "Mistborn",
                        Description = "Fresh series description"
                    },
                    Books = new List<AudibleSearchResult>
                    {
                        new()
                        {
                            Asin = "BOOK1",
                            Title = "The Final Empire",
                            ImageUrl = "https://example.com/final-empire.jpg"
                        }
                    }
                });

            var controller = new MetadataController(
                metadataService.Object,
                audible.Object,
                audnexus.Object,
                imageCache.Object,
                memoryCache,
                audiobookRepository.Object,
                asinLookup.Object,
                authorCatalogService.Object,
                seriesCatalogService.Object,
                logger.Object);

            var result = await controller.RefreshSeries(new MetadataController.SeriesLookupRefreshRequest
            {
                Name = "Mistborn",
                Region = "us"
            });

            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(ok.Value);

            Assert.Equal("/config/cache/images/series/SERIES123.jpg", payload.CachedPath);
            Assert.Equal("https://example.com/final-empire.jpg", payload.Image);
            Assert.Equal("Fresh series description", payload.Description);
            Assert.Equal(1, payload.TotalBooks);

            imageCache.Verify(
                service => service.MoveToSeriesLibraryStorageAsync("SERIES123", "https://example.com/final-empire.jpg", true),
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
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var metadataService = new Mock<IAudiobookMetadataService>();
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audnexus = new Mock<IAudnexusService>();
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var asinLookup = new Mock<IAsinLookupService>();
            var authorCatalogService = new Mock<IAuthorCatalogService>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();
            var logger = new Mock<ILogger<MetadataController>>();

            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Mistborn", "us", 5, null, false, null, It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResult
                {
                    Series = new SeriesLookupItem
                    {
                        Asin = "SERIES123",
                        Name = "Mistborn",
                        Image = "mistborn.jpg",
                        Description = "Series description"
                    },
                    Books = new List<AudibleSearchResult>
                    {
                        new()
                        {
                            Asin = "BOOK1",
                            Title = "The Final Empire",
                            ImageUrl = "book1.jpg",
                            Language = "english",
                            Authors = new List<AudibleAuthor> { new() { Name = "Brandon Sanderson" } },
                            Narrators = new List<AudibleNarrator> { new() { Name = "Narrator Example" } },
                            Series = new List<AudibleSeries> { new() { Name = "Mistborn", Position = "1" } }
                        }
                    }
                });

            var controller = new MetadataController(
                metadataService.Object,
                audible.Object,
                audnexus.Object,
                imageCache.Object,
                memoryCache,
                audiobookRepository.Object,
                asinLookup.Object,
                authorCatalogService.Object,
                seriesCatalogService.Object,
                logger.Object);

            var result = await controller.GetSeriesBooks("Mistborn", "us", 5);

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

        // "Alchemy": the library's books name series B0CB7XHPTH, which Audible's name search never
        // returns.
        private const string AlchemyAsin = "B0CB7XHPTH";
        // Another Audible series that is also named "Alchemy": its cache row has the same name key,
        // and an exact name lookup finds it.
        private const string OtherAlchemyAsin = "B0ALCHEMY2";

        private static MetadataController CreateController(
            MemoryCache memoryCache,
            Mock<AudibleService> audible,
            Mock<IImageCacheService> imageCache,
            Mock<IAudiobookRepository> audiobookRepository,
            Mock<ISeriesCatalogService> seriesCatalogService)
        {
            return new MetadataController(
                new Mock<IAudiobookMetadataService>().Object,
                audible.Object,
                new Mock<IAudnexusService>().Object,
                imageCache.Object,
                memoryCache,
                audiobookRepository.Object,
                new Mock<IAsinLookupService>().Object,
                new Mock<IAuthorCatalogService>().Object,
                seriesCatalogService.Object,
                Mock.Of<ILogger<MetadataController>>());
        }

        private static SeriesCatalogFetchResult AlchemyCatalog() => new()
        {
            Series = new SeriesLookupItem { Asin = AlchemyAsin, Name = "Alchemy" },
            Books = new List<AudibleSearchResult>
            {
                new() { Asin = "ALCHEMY01", Title = "Alchemy, Book 1" },
                new() { Asin = "ALCHEMY02", Title = "Alchemy, Book 2" }
            }
        };

        [Fact]
        public async Task GetSeriesBooks_PassesSeriesAsinToCatalog()
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var seriesCatalogService = new Mock<ISeriesCatalogService>();
            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Alchemy", "us", 250, null, false, AlchemyAsin, It.IsAny<CancellationToken>()))
                .ReturnsAsync(AlchemyCatalog());
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), new Mock<IAudiobookRepository>(), seriesCatalogService);

            var result = await controller.GetSeriesBooks("Alchemy", "us", asin: AlchemyAsin);

            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesCatalogResponse>(ok.Value);
            Assert.Equal(AlchemyAsin, payload.Series.Asin);
            Assert.Equal(2, payload.TotalBooks);
        }

        [Fact]
        public async Task RefreshSeriesBooks_PassesSeriesAsinToCatalog()
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var seriesCatalogService = new Mock<ISeriesCatalogService>();
            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Alchemy", "us", 250, null, true, AlchemyAsin, It.IsAny<CancellationToken>()))
                .ReturnsAsync(AlchemyCatalog());
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), new Mock<IAudiobookRepository>(), seriesCatalogService);

            var result = await controller.RefreshSeriesBooks(new MetadataController.SeriesCatalogRefreshRequest
            {
                Name = "Alchemy",
                Region = "us",
                Asin = AlchemyAsin
            });

            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesCatalogResponse>(ok.Value);
            Assert.Equal(AlchemyAsin, payload.Series.Asin);
        }

        [Fact]
        public async Task LookupSeries_AsinGiven_PassesItToCatalog_AndIgnoresEntryCachedUnderTheNameForAnotherSeriesOfThatName()
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();

            audiobookRepository
                .Setup(repository => repository.GetCachedSeriesByNameAsync("Alchemy", "us"))
                .ReturnsAsync(new SeriesCacheEntry
                {
                    SeriesName = "Alchemy",
                    SeriesNameNormalized = "alchemy",
                    SeriesAsin = OtherAlchemyAsin,
                    Region = "us",
                    CatalogBooks = new List<CachedSeriesCatalogBook> { new() { Title = "Another Alchemy Book" } }
                });
            audiobookRepository
                .Setup(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()))
                .ReturnsAsync((SeriesCacheEntry entry) => entry);
            audible
                .Setup(service => service.GetSeriesByAsinAsync(AlchemyAsin, "us"))
                .ReturnsAsync(new SeriesLookupItem { Asin = AlchemyAsin, Name = "Alchemy" });
            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Alchemy", "us", 250, null, false, AlchemyAsin, It.IsAny<CancellationToken>()))
                .ReturnsAsync(AlchemyCatalog());
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), audiobookRepository, seriesCatalogService);

            var result = await controller.LookupSeries("Alchemy", "us", AlchemyAsin);

            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(ok.Value);
            Assert.Equal(AlchemyAsin, payload.Asin);
            Assert.Equal("Alchemy", payload.Name);
            Assert.Equal(2, payload.TotalBooks);
            seriesCatalogService.Verify(
                service => service.GetCatalogAsync("Alchemy", "us", 250, null, false, AlchemyAsin, It.IsAny<CancellationToken>()),
                Times.Once);
        }

        [Fact]
        public async Task LookupSeries_AsinGiven_IgnoresLookupCachedInMemoryForAnotherSeriesOfThatName()
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();

            audiobookRepository
                .Setup(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()))
                .ReturnsAsync((SeriesCacheEntry entry) => entry);
            // Looked up by name alone, "Alchemy" resolves to the other series of that name ...
            audible
                .Setup(service => service.LookupSeriesAsync("Alchemy", "us"))
                .ReturnsAsync(new SeriesLookupItem { Asin = OtherAlchemyAsin, Name = "Alchemy" });
            audible
                .Setup(service => service.GetSeriesByAsinAsync(AlchemyAsin, "us"))
                .ReturnsAsync(new SeriesLookupItem { Asin = AlchemyAsin, Name = "Alchemy" });
            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Alchemy", "us", 250, null, false, AlchemyAsin, It.IsAny<CancellationToken>()))
                .ReturnsAsync(AlchemyCatalog());
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), audiobookRepository, seriesCatalogService);

            var byName = await controller.LookupSeries("Alchemy", "us");
            // ... and that answer, cached in memory under the name, must not hide the given ASIN.
            var byAsin = await controller.LookupSeries("Alchemy", "us", AlchemyAsin);

            var byNamePayload = Assert.IsType<MetadataController.SeriesLookupResponse>(Assert.IsType<OkObjectResult>(byName.Result).Value);
            Assert.Equal(OtherAlchemyAsin, byNamePayload.Asin);
            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(Assert.IsType<OkObjectResult>(byAsin.Result).Value);
            Assert.Equal(AlchemyAsin, payload.Asin);
            Assert.Equal("Alchemy", payload.Name);
        }

        [Fact]
        public async Task LookupSeries_AsinGiven_IgnoresLookupCachedInMemoryWithoutAsin()
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();

            audiobookRepository
                .Setup(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()))
                .ReturnsAsync((SeriesCacheEntry entry) => entry);
            // Looked up by name alone, "Alchemy" resolves to a series without an ASIN ...
            audible
                .Setup(service => service.LookupSeriesAsync("Alchemy", "us"))
                .ReturnsAsync(new SeriesLookupItem { Asin = null, Name = "Alchemy" });
            audible
                .Setup(service => service.GetSeriesByAsinAsync(AlchemyAsin, "us"))
                .ReturnsAsync(new SeriesLookupItem { Asin = AlchemyAsin, Name = "Alchemy", Description = "From Audible" });
            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Alchemy", "us", 250, null, false, AlchemyAsin, It.IsAny<CancellationToken>()))
                .ReturnsAsync(AlchemyCatalog());
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), audiobookRepository, seriesCatalogService);

            await controller.LookupSeries("Alchemy", "us");
            // ... which says nothing about the given ASIN's series, so it isn't served for it.
            var byAsin = await controller.LookupSeries("Alchemy", "us", AlchemyAsin);

            var payload = Assert.IsType<MetadataController.SeriesLookupResponse>(Assert.IsType<OkObjectResult>(byAsin.Result).Value);
            Assert.Equal(AlchemyAsin, payload.Asin);
            Assert.Equal("From Audible", payload.Description);
            Assert.Equal(2, payload.TotalBooks);
            audible.Verify(service => service.GetSeriesByAsinAsync(AlchemyAsin, "us"), Times.Once);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task LookupSeries_AsinUnknownToAudible_ReturnsNotFound_WithoutNameLookup(bool refresh)
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();

            audible
                .Setup(service => service.GetSeriesByAsinAsync(AlchemyAsin, "us"))
                .ReturnsAsync((SeriesLookupItem?)null);
            // A series of that name exists, but it isn't the series the ASIN names.
            audible
                .Setup(service => service.LookupSeriesAsync("Alchemy", "us"))
                .ReturnsAsync(new SeriesLookupItem { Asin = OtherAlchemyAsin, Name = "Alchemy" });
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), audiobookRepository, seriesCatalogService);

            var result = refresh
                ? await controller.RefreshSeries(new MetadataController.SeriesLookupRefreshRequest
                {
                    Name = "Alchemy",
                    Region = "us",
                    Asin = AlchemyAsin
                })
                : await controller.LookupSeries("Alchemy", "us", AlchemyAsin);

            Assert.IsType<NotFoundObjectResult>(result.Result);
            audible.Verify(service => service.LookupSeriesAsync(It.IsAny<string>(), It.IsAny<string>()), Times.Never);
            seriesCatalogService.Verify(
                service => service.GetCatalogAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<int>(), It.IsAny<string?>(), It.IsAny<bool>(),
                    It.IsAny<string?>(), It.IsAny<CancellationToken>()),
                Times.Never);
            audiobookRepository.Verify(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()), Times.Never);
        }

        [Theory]
        [InlineData("not-an-asin")]
        [InlineData("B0CB7XHPT")]
        [InlineData("B0CB7XHPTH1")]
        public async Task GetSeriesBooks_MalformedAsin_IsIgnored(string asin)
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var seriesCatalogService = new Mock<ISeriesCatalogService>();
            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Alchemy", "us", 250, null, false, null, It.IsAny<CancellationToken>()))
                .ReturnsAsync(AlchemyCatalog());
            seriesCatalogService
                .Setup(service => service.GetCatalogAsync("Alchemy", "us", 250, null, true, null, It.IsAny<CancellationToken>()))
                .ReturnsAsync(AlchemyCatalog());
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), new Mock<IAudiobookRepository>(), seriesCatalogService);

            var fetched = await controller.GetSeriesBooks("Alchemy", "us", asin: asin);
            var refreshed = await controller.RefreshSeriesBooks(new MetadataController.SeriesCatalogRefreshRequest
            {
                Name = "Alchemy",
                Region = "us",
                Asin = asin
            });

            Assert.IsType<OkObjectResult>(fetched.Result);
            Assert.IsType<OkObjectResult>(refreshed.Result);
        }

        [Theory]
        [InlineData("not-an-asin")]
        [InlineData("B0CB7XHPT")]
        [InlineData("B0CB7XHPTH1")]
        public async Task LookupSeries_MalformedAsin_IsIgnored(string asin)
        {
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var audible = new Mock<AudibleService>(SharedHttpClient, Mock.Of<ILogger<AudibleService>>()) { CallBase = false };
            var audiobookRepository = new Mock<IAudiobookRepository>();
            var seriesCatalogService = new Mock<ISeriesCatalogService>();
            audiobookRepository
                .Setup(repository => repository.UpsertCachedSeriesAsync(It.IsAny<SeriesCacheEntry>()))
                .ReturnsAsync((SeriesCacheEntry entry) => entry);
            audible
                .Setup(service => service.LookupSeriesAsync("Alchemy", "us"))
                .ReturnsAsync(new SeriesLookupItem { Asin = AlchemyAsin, Name = "Alchemy" });
            var controller = CreateController(memoryCache, audible, new Mock<IImageCacheService>(), audiobookRepository, seriesCatalogService);

            var fetched = await controller.LookupSeries("Alchemy", "us", asin);
            var refreshed = await controller.RefreshSeries(new MetadataController.SeriesLookupRefreshRequest
            {
                Name = "Alchemy",
                Region = "us",
                Asin = asin
            });

            Assert.Equal(AlchemyAsin, Assert.IsType<MetadataController.SeriesLookupResponse>(Assert.IsType<OkObjectResult>(fetched.Result).Value).Asin);
            Assert.Equal(AlchemyAsin, Assert.IsType<MetadataController.SeriesLookupResponse>(Assert.IsType<OkObjectResult>(refreshed.Result).Value).Asin);
            audible.Verify(service => service.GetSeriesByAsinAsync(It.IsNotIn(AlchemyAsin), It.IsAny<string>()), Times.Never);
        }
    }
}
