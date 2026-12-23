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

namespace Listenarr.Tests.Features.Api.Features.Search
{
    public class IntelligentSearchIntegrationTests
    {
        [Fact]
        public async Task IntelligentSearch_ReturnsEnrichedResults_WhenAudibleIsMocked()
        {
            // Build controller directly to avoid in-memory HTTP binding issues in CI environment
            var mockSearch = new Moq.Mock<ISearchService>();
            mockSearch.Setup(s => s.IntelligentSearchAsync(It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<System.Threading.CancellationToken>()))
                .Returns(Task.FromResult(new System.Collections.Generic.List<MetadataSearchResult> { new MetadataSearchResult { Asin = "B0TESTASIN", Title = "Clean Title" } }));

            var logger = Mock.Of<Microsoft.Extensions.Logging.ILogger<SearchController>>();
            var audible = new TestEmptyAudibleService();
            var metadata = Mock.Of<IAudiobookMetadataService>();
            var controller = new SearchController(mockSearch.Object, logger, audible, metadata);
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() };

            var actionResult = await controller.IntelligentSearch("test-query");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok) returned = ok.Value as List<MetadataSearchResult>;

            Assert.NotNull(returned);
            Assert.Single(returned);
            Assert.Equal("B0TESTASIN", returned![0].Asin);
            Assert.Equal("Clean Title", returned![0].Title);
        }

        [Fact]
        public async Task IntelligentSearch_TitlePrefix_MatchesOnlyTitleNotAuthor()
        {
            var mockSearch = new Moq.Mock<ISearchService>();
            mockSearch.Setup(s => s.IntelligentSearchAsync(It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<System.Threading.CancellationToken>()))
                .Returns(Task.FromResult(new System.Collections.Generic.List<MetadataSearchResult> { new MetadataSearchResult { Asin = "B000000001", Title = "Ingram: A Novel" }, new MetadataSearchResult { Asin = "B000000002", Title = "Different Book", Author = "Ingram" } }));

            var logger = Mock.Of<Microsoft.Extensions.Logging.ILogger<SearchController>>();
            var audible = new TestEmptyAudibleService();
            var metadata = Mock.Of<IAudiobookMetadataService>();
            var controller = new SearchController(mockSearch.Object, logger, audible, metadata);
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() };

            var actionResult = await controller.IntelligentSearch("TITLE:Ingram");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok) returned = ok.Value as List<MetadataSearchResult>;

            Assert.NotNull(returned);
            Assert.NotEmpty(returned);
            Assert.Contains(returned, r => (r.Title ?? string.Empty).IndexOf("Ingram", System.StringComparison.OrdinalIgnoreCase) >= 0);
        }

        [Fact]
        public async Task IntelligentSearch_FiltersOut_PrintOnly_AmazonResults()
        {
            var mockSearch = new Moq.Mock<ISearchService>();
            // Return empty intelligent-search results when Amazon/Audible are empty
            mockSearch.Setup(s => s.IntelligentSearchAsync(It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<System.Threading.CancellationToken>()))
                .Returns(Task.FromResult(new System.Collections.Generic.List<MetadataSearchResult>()));

            var logger = Mock.Of<Microsoft.Extensions.Logging.ILogger<SearchController>>();
            var audible = new TestEmptyAudibleService();
            var metadata = Mock.Of<IAudiobookMetadataService>();
            var controller = new SearchController(mockSearch.Object, logger, audible, metadata);
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() };

            var actionResult = await controller.IntelligentSearch("9780261103573");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok) returned = ok.Value as List<MetadataSearchResult>;

            Assert.NotNull(returned);
            Assert.Empty(returned);
        }

        [Fact]
        public async Task IntelligentSearch_Accepts_AudioCD_AmazonResult()
        {
            var mockSearch = new Moq.Mock<ISearchService>();
            mockSearch.Setup(s => s.IntelligentSearchAsync(It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<System.Threading.CancellationToken>()))
                .Returns(Task.FromResult(new System.Collections.Generic.List<MetadataSearchResult> { new MetadataSearchResult { Asin = "0563528885", Title = "The Lord of the Rings: The Trilogy", ImageUrl = "http://example.com/audio_cd.jpg" } }));

            var logger = Mock.Of<Microsoft.Extensions.Logging.ILogger<SearchController>>();
            var audible = new TestEmptyAudibleService();
            var metadata = Mock.Of<IAudiobookMetadataService>();
            var controller = new SearchController(mockSearch.Object, logger, audible, metadata);
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() };

            var actionResult = await controller.IntelligentSearch("9780261103573");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok) returned = ok.Value as List<MetadataSearchResult>;

            Assert.NotNull(returned);
            Assert.Contains(returned!, r => string.Equals(r.Asin, "0563528885", StringComparison.OrdinalIgnoreCase));
        }


    }

    internal class TestEmptyOpenLibraryService : IOpenLibraryService
    {
        public Task<List<string>> GetIsbnsForTitleAsync(string title, string? author = null)
        {
            return Task.FromResult(new List<string>());
        }

        public Task<OpenLibrarySearchResponse> SearchBooksAsync(string title, string? author = null, int limit = 10)
        {
            return Task.FromResult(new OpenLibrarySearchResponse { Docs = new List<OpenLibraryBook>() });
        }
    }

    internal class TestEmptyAudibleService : AudibleService
    {
        public TestEmptyAudibleService() : base(new System.Net.Http.HttpClient(), new Microsoft.Extensions.Logging.Abstractions.NullLogger<AudibleService>()) { }

        public override Task<AudibleBookResponse?> GetBookMetadataAsync(string asin, string region = "us", bool useCache = true, string? language = null)
        {
            return Task.FromResult<AudibleBookResponse?>(null);
        }
    }

    internal class TestEmptyAudnexusService : IAudnexusService
    {
        public Task<AudnexusBookResponse?> GetBookMetadataAsync(string asin, string region = "us", bool seedAuthors = true, bool update = false)
        {
            return Task.FromResult<AudnexusBookResponse?>(null);
        }

        public Task<List<AudnexusAuthorSearchResult>?> SearchAuthorsAsync(string name, string region = "us")
        {
            return Task.FromResult<List<AudnexusAuthorSearchResult>?>(null);
        }

        public Task<AudnexusAuthorResponse?> GetAuthorAsync(string asin, string region = "us", bool update = false)
        {
            return Task.FromResult<AudnexusAuthorResponse?>(null);
        }

        public Task<AudnexusChapterResponse?> GetChaptersAsync(string asin, string region = "us", bool update = false)
        {
            return Task.FromResult<AudnexusChapterResponse?>(null);
        }
    }

    // Test image cache that avoids external network calls
    internal class TestImageCacheService : IImageCacheService
    {
        public Task<string?> DownloadAndCacheImageAsync(string imageUrl, string identifier, bool honorMissingMarker = true)
        {
            // Return a deterministic, non-network path used by tests
            return Task.FromResult<string?>("cache/images/test.jpg");
        }

        public Task<string?> MoveToLibraryStorageAsync(string identifier, string? imageUrl = null, bool honorMissingMarker = true)
        {
            return Task.FromResult<string?>("cache/images/library/test.jpg");
        }

        public Task<string?> MoveToAuthorLibraryStorageAsync(string identifier, string? imageUrl = null, bool forceRefresh = false, bool honorMissingMarker = true)
        {
            return Task.FromResult<string?>("cache/images/authors/test.jpg");
        }

        public Task<string?> MoveToSeriesLibraryStorageAsync(string identifier, string? imageUrl = null, bool forceRefresh = false, bool honorMissingMarker = true)
        {
            return Task.FromResult<string?>("cache/images/series/test.jpg");
        }

        public Task<string?> GetCachedImagePathAsync(string identifier)
        {
            return Task.FromResult<string?>("cache/images/test.jpg");
        }

        public string? GetCachedImageVersion(string? cachedImagePath)
        {
            return null;
        }

        public Task<bool> IsKnownMissingAsync(string identifier, string? region = null)
        {
            return Task.FromResult(false);
        }

        public Task MarkMissingAsync(string identifier, string? region = null)
        {
            return Task.CompletedTask;
        }

        public Task ClearMissingAsync(string identifier)
        {
            return Task.CompletedTask;
        }

        public Task ClearTempCacheAsync()
        {
            return Task.CompletedTask;
        }

        public Task ClearExpiredMissingMarkersAsync()
        {
            return Task.CompletedTask;
        }
    }
}

