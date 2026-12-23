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
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Listenarr.Infrastructure.Persistence.Repositories;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Metadata
{
    [Trait("Name", "MetadataController_AuthorLookupTests")]
    [Trait("Category", "Metadata")]
    public class MetadataController_AuthorLookupTests : BaseTests
    {
        private MetadataController CreateController(
            IImageCacheService imageCache,
            IMemoryCache memoryCache,
            IAudiobookRepository audiobookRepository)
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
                Mock.Of<ISeriesCatalogService>(),
                Mock.Of<ILogger<MetadataController>>());
        }

        [Fact]
        public async Task LookupAuthor_PrefersCachedImage_AndReturnsBiographyAndSimilarAuthors()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetAuthorAsinByNameAsync("Andy Weir"))
                .ReturnsAsync("AUTHOR123");

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHOR123"))
                .ReturnsAsync("config/cache/images/authors/AUTHOR123.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Andy Weir", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("AUTHOR123", payload.Asin);
            Assert.Equal("Andy Weir", payload.Name);
            Assert.Equal("/config/cache/images/authors/AUTHOR123.jpg", payload.CachedPath);
            Assert.Equal("Audible biography", payload.Description);
            Assert.Collection(
                payload.SimilarAuthors,
                author => Assert.Equal("Blake Crouch", author.Name),
                author => Assert.Equal("Ernest Cline", author.Name));

            imageCache.Verify(
                service => service.MoveToAuthorLibraryStorageAsync(
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<bool>(),
                    It.IsAny<bool>()),
                Times.Never);
        }

        [Fact]
        public async Task LookupAuthor_UsesPersistedAuthorCache_BeforeAudible()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedAuthorByNameAsync("Andy Weir", "us"))
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithName("Andy Weir")
                    .WithAsin("AUTHOR123")
                    .WithImageUrl("https://example.com/andy-weir.jpg")
                    .WithDescription("Persisted biography")
                    .WithSimilarAuthor("SIM123", "Blake Crouch")
                    .Build());

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHOR123"))
                .ReturnsAsync("config/cache/images/authors/AUTHOR123.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Andy Weir", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("AUTHOR123", payload.Asin);
            Assert.Equal("Andy Weir", payload.Name);
            Assert.Equal("Persisted biography", payload.Description);
            Assert.Equal("/config/cache/images/authors/AUTHOR123.jpg", payload.CachedPath);
            Assert.Single(payload.SimilarAuthors);
        }

        [Fact]
        public async Task LookupAuthor_RefreshesMissingCachedImage_FromAudibleAndStoresIt()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedAuthorByNameAsync("Andy Weir", "us"))
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithName("Andy Weir")
                    .WithAsin("AUTHOR123")
                    .WithImageUrl("https://db.example.com/andy-weir.jpg")
                    .WithDescription("Persisted biography")
                    .WithSimilarAuthor("SIM123", "Blake Crouch")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHOR123"))
                .ReturnsAsync((string?)null);

            imageCache
                .Setup(service => service.MoveToAuthorLibraryStorageAsync(
                    "AUTHOR123",
                    "https://93.184.216.34/andy-weir.jpg",
                    false,
                    true))
                .ReturnsAsync("config/cache/images/authors/AUTHOR123.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Andy Weir", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("/config/cache/images/authors/AUTHOR123.jpg", payload.CachedPath);
            Assert.Equal("https://93.184.216.34/andy-weir.jpg", payload.Image);
            Assert.Equal("Audible biography", payload.Description);

            imageCache.Verify(
                service => service.MoveToAuthorLibraryStorageAsync(
                    "AUTHOR123",
                    "https://93.184.216.34/andy-weir.jpg",
                    false,
                    true),
                Times.Once);
            audiobookRepository.Verify(
                repository => repository.UpsertCachedAuthorAsync(It.Is<AuthorCacheEntry>(entry =>
                    entry.AuthorAsin == "AUTHOR123" &&
                    entry.ImageUrl == "https://93.184.216.34/andy-weir.jpg")),
                Times.Once);
        }

        [Fact]
        public async Task LookupAuthor_RefreshesPersistedBiographyOnlyEntry_ToLoadSimilarAuthors()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedAuthorByNameAsync("Andy Weir", "us"))
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithName("Andy Weir")
                    .WithAsin("AUTHORBIO1")
                    .WithImageUrl("https://example.com/andy-weir.jpg")
                    .WithDescription("Persisted Audible biography")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHORBIO1"))
                .ReturnsAsync("config/cache/images/authors/AUTHORBIO1.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Andy Weir", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("Persisted Audible biography", payload.Description);
            Assert.Single(payload.SimilarAuthors);
            Assert.Equal("Blake Crouch", payload.SimilarAuthors[0].Name);
        }

        [Fact]
        public async Task LookupAuthor_RefreshesPartialPersistedCache_WithBiographyAndSimilarAuthors()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedAuthorByNameAsync("Andy Weir", "us"))
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithName("Andy Weir")
                    .WithAsin("AUTHORPART1")
                    .WithImageUrl("https://example.com/andy-weir.jpg")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHORPART1"))
                .ReturnsAsync("config/cache/images/authors/AUTHORPART1.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Andy Weir", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("Audnexus biography", payload.Description);
            Assert.Single(payload.SimilarAuthors);
            Assert.Equal("Blake Crouch", payload.SimilarAuthors[0].Name);

            audiobookRepository.Verify(
                repository => repository.UpsertCachedAuthorAsync(It.Is<AuthorCacheEntry>(entry =>
                    entry.AuthorAsin == "AUTHORPART1" &&
                    entry.Description == "Audnexus biography" &&
                    entry.SimilarAuthors != null &&
                    entry.SimilarAuthors.Count == 1)),
                Times.Once);
        }

        [Fact]
        public async Task LookupAuthor_FallsBackToAudnexus_WhenAudibleCannotHydrateMissingFields()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedAuthorByNameAsync("Fallback Author", "us"))
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithName("Fallback Author")
                    .WithAsin("AUTHORFALL1")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHORFALL1"))
                .ReturnsAsync((string?)null);

            imageCache
                .Setup(service => service.MoveToAuthorLibraryStorageAsync(
                    "AUTHORFALL1",
                    "https://audnexus.example.com/andy-weir.jpg",
                    false,
                    true))
                .ReturnsAsync("config/cache/images/authors/AUTHORFALL1.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Fallback Author", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("/config/cache/images/authors/AUTHORFALL1.jpg", payload.CachedPath);
            Assert.Equal("https://audnexus.example.com/andy-weir.jpg", payload.Image);
            Assert.Equal("Audnexus biography", payload.Description);
            Assert.Single(payload.SimilarAuthors);
            Assert.Equal("Blake Crouch", payload.SimilarAuthors[0].Name);

            imageCache.Verify(
                service => service.MoveToAuthorLibraryStorageAsync(
                    "AUTHORFALL1",
                    "https://audnexus.example.com/andy-weir.jpg",
                    false,
                    true),
                Times.Once);
            audiobookRepository.Verify(
                repository => repository.UpsertCachedAuthorAsync(It.Is<AuthorCacheEntry>(entry =>
                    entry.AuthorAsin == "AUTHORFALL1" &&
                    entry.ImageUrl == "https://audnexus.example.com/andy-weir.jpg" &&
                    entry.Description == "Audnexus biography" &&
                    entry.SimilarAuthors != null &&
                    entry.SimilarAuthors.Count == 1)),
                Times.Once);
        }

        [Fact]
        public async Task LookupAuthor_RefreshRequest_BypassesCachedLookupAndRecachesFreshMetadata()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedAuthorByNameAsync("Andy Weir", "us"))
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithName("Andy Weir")
                    .WithAsin("AUTHORFRESH1")
                    .WithImageUrl("https://old.example.com/andy-weir.jpg")
                    .WithDescription("Old biography")
                    .WithSimilarAuthor("SIMOLD", "Old Similar Author")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHORFRESH1"))
                .ReturnsAsync("config/cache/images/authors/AUTHORFRESH1.jpg");

            imageCache
                .Setup(service => service.MoveToAuthorLibraryStorageAsync(
                    "AUTHORFRESH1",
                    "https://fresh.example.com/andy-weir.jpg",
                    true,
                    true))
                .ReturnsAsync("config/cache/images/authors/AUTHORFRESH1.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.RefreshAuthor(new MetadataController.AuthorLookupRefreshRequest
            {
                Name = "Andy Weir",
                Region = "us"
            });

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("Fresh biography", payload.Description);
            Assert.Single(payload.SimilarAuthors);
            Assert.Equal("Blake Crouch", payload.SimilarAuthors[0].Name);
            Assert.Equal("/config/cache/images/authors/AUTHORFRESH1.jpg", payload.CachedPath);

            imageCache.Verify(
                service => service.MoveToAuthorLibraryStorageAsync(
                    "AUTHORFRESH1",
                    "https://fresh.example.com/andy-weir.jpg",
                    true,
                    true),
                Times.Once);
            audiobookRepository.Verify(
                repository => repository.UpsertCachedAuthorAsync(It.Is<AuthorCacheEntry>(entry =>
                    entry.AuthorAsin == "AUTHORFRESH1" &&
                    entry.Description == "Fresh biography" &&
                    entry.SimilarAuthors != null &&
                    entry.SimilarAuthors.Count == 1 &&
                    entry.SimilarAuthors[0].Name == "Blake Crouch")),
                Times.Once);
        }

        [Fact]
        public async Task LookupAuthor_WhenAsinIsProvided_DoesNotReuseNameOnlyMemoryCacheEntry()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();
            var audiobookRepository = new Mock<IAudiobookRepository>();

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHOR1"))
                .ReturnsAsync("config/cache/images/authors/AUTHOR1.jpg");

            imageCache
                .Setup(service => service.GetCachedImagePathAsync("AUTHOR2"))
                .ReturnsAsync("config/cache/images/authors/AUTHOR2.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository.Object);

            // When
            var initialResult = await controller.LookupAuthor("Alex Smith", "us");
            var specificResult = await controller.LookupAuthor("Alex Smith", "us", "AUTHOR2");

            // Then
            var initialOk = Assert.IsType<OkObjectResult>(initialResult.Result);
            var initialPayload = Assert.IsType<MetadataController.AuthorLookupResponse>(initialOk.Value);
            Assert.Equal("AUTHOR1", initialPayload.Asin);

            var specificOk = Assert.IsType<OkObjectResult>(specificResult.Result);
            var specificPayload = Assert.IsType<MetadataController.AuthorLookupResponse>(specificOk.Value);

            Assert.Equal("AUTHOR2", specificPayload.Asin);
            Assert.Equal("Second Alex Smith", specificPayload.Description);
            Assert.Equal("/config/cache/images/authors/AUTHOR2.jpg", specificPayload.CachedPath);
            Assert.Single(specificPayload.SimilarAuthors);
            Assert.Equal("Author Two Friend", specificPayload.SimilarAuthors[0].Name);
        }

        [Fact]
        public async Task LookupAuthor_FallsBackToNameLookup_WhenStoredAuthorAsinIsUnavailable()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            var imageCache = new Mock<IImageCacheService>();

            // A partially resolved co-authored book leaves John Smith without a usable stored
            // ASIN: the list holds only the first and third authors' ASINs, so position two
            // would otherwise hand him the third author's portrait.
            var options = new DbContextOptionsBuilder<ListenArrDbContext>()
                .UseInMemoryDatabase(Guid.NewGuid().ToString())
                .Options;
            await using var db = new ListenArrDbContext(options);
            db.Audiobooks.Add(new AudiobookBuilder()
                .WithTitle("A Book With Three Authors")
                .WithAuthor("Jane Doe")
                .WithAuthor("John Smith")
                .WithAuthor("Kim Lee")
                .WithAuthorAsin("B00JANEDOE")
                .WithAuthorAsin("B00KIMLEE1")
                .Build());
            await db.SaveChangesAsync();
            var audiobookRepository = new AudiobookRepository(db);

            // If the lookup wrongly trusted position two, this cached portrait would be served
            // for John Smith instead of his own.
            imageCache
                .Setup(service => service.GetCachedImagePathAsync("B00KIMLEE1"))
                .ReturnsAsync("config/cache/images/authors/B00KIMLEE1.jpg");

            imageCache
                .Setup(service => service.MoveToAuthorLibraryStorageAsync(
                    "B00JOHNSMITH",
                    "https://example.com/john-smith.jpg",
                    false,
                    true))
                .ReturnsAsync("config/cache/images/authors/B00JOHNSMITH.jpg");

            var controller = CreateController(imageCache.Object, memoryCache, audiobookRepository);

            // When
            var result = await controller.LookupAuthor("John Smith", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("B00JOHNSMITH", payload.Asin);
            Assert.Equal("John Smith", payload.Name);
            Assert.Equal("https://example.com/john-smith.jpg", payload.Image);
            Assert.Equal("/config/cache/images/authors/B00JOHNSMITH.jpg", payload.CachedPath);

            imageCache.Verify(service => service.GetCachedImagePathAsync("B00KIMLEE1"), Times.Never);
            imageCache.Verify(
                service => service.MoveToAuthorLibraryStorageAsync(
                    "B00JOHNSMITH",
                    "https://example.com/john-smith.jpg",
                    false,
                    true),
                Times.Once);
        }

        [Fact]
        public async Task LookupAuthor_SkipsImageDownload_WhenFreshMissingMarkerExists()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            using var imageCacheLayout = new ImageCacheTestLayout();
            await imageCacheLayout.Service.MarkMissingAsync("AUTHORMISS1");
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.GetCachedAuthorByNameAsync("Missing Author", "us"))
                .ReturnsAsync(new AuthorCacheEntryBuilder()
                    .WithName("Missing Author")
                    .WithAsin("AUTHORMISS1")
                    .WithImageUrl("https://example.com/andy-weir.jpg")
                    .WithDescription("Persisted biography")
                    .WithSimilarAuthor("SIM123", "Blake Crouch")
                    .Build());

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            var controller = CreateController(imageCacheLayout.Service, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Missing Author", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("AUTHORMISS1", payload.Asin);
            Assert.Equal("Persisted biography", payload.Description);
            Assert.Equal("https://example.com/andy-weir.jpg", payload.Image);
            Assert.Null(payload.CachedPath);
            Assert.Equal(0, imageCacheLayout.HttpRequestCount);
            Assert.True(await imageCacheLayout.Service.IsKnownMissingAsync("AUTHORMISS1"));
        }

        [Fact]
        public async Task LookupAuthor_SkipsProviderImageDownload_WhenFreshMissingMarkerExists()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            using var imageCacheLayout = new ImageCacheTestLayout();
            await imageCacheLayout.Service.MarkMissingAsync("AUTHOR123");
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            var controller = CreateController(imageCacheLayout.Service, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.LookupAuthor("Andy Weir", "us");

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("AUTHOR123", payload.Asin);
            Assert.Equal("Audible biography", payload.Description);
            Assert.Equal("https://93.184.216.34/andy-weir.jpg", payload.Image);
            Assert.Null(payload.CachedPath);
            Assert.Equal(0, imageCacheLayout.HttpRequestCount);
            Assert.True(await imageCacheLayout.Service.IsKnownMissingAsync("AUTHOR123"));
        }

        [Fact]
        public async Task RefreshAuthor_IgnoresFreshMissingMarker_AndCachesRefreshedImage()
        {
            // Given
            using var memoryCache = new MemoryCache(new MemoryCacheOptions());
            using var imageCacheLayout = new ImageCacheTestLayout(_ => ImageCacheTestLayout.CreateImageResponse());
            await imageCacheLayout.Service.MarkMissingAsync("AUTHOR123");
            var audiobookRepository = new Mock<IAudiobookRepository>();

            audiobookRepository
                .Setup(repository => repository.UpsertCachedAuthorAsync(It.IsAny<AuthorCacheEntry>()))
                .ReturnsAsync((AuthorCacheEntry entry) => entry);

            var controller = CreateController(imageCacheLayout.Service, memoryCache, audiobookRepository.Object);

            // When
            var result = await controller.RefreshAuthor(new MetadataController.AuthorLookupRefreshRequest
            {
                Name = "Andy Weir",
                Region = "us"
            });

            // Then
            var ok = Assert.IsType<OkObjectResult>(result.Result);
            var payload = Assert.IsType<MetadataController.AuthorLookupResponse>(ok.Value);

            Assert.Equal("AUTHOR123", payload.Asin);
            Assert.StartsWith("/config/cache/images/authors/AUTHOR123.jpg?v=", payload.CachedPath);
            Assert.Equal(1, imageCacheLayout.HttpRequestCount);
            Assert.False(await imageCacheLayout.Service.IsKnownMissingAsync("AUTHOR123"));
            Assert.True(File.Exists(Path.Join(imageCacheLayout.AuthorCachePath, "AUTHOR123.jpg")));
        }
    }
}
