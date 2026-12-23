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
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Api.Features.Search
{
    /// <summary>
    /// MapMetadataResultToAudibleAsync reshapes a MetadataSearchResult into the Audible response
    /// shape. When the Audible product lookup cannot be made, it falls back to the fields the
    /// metadata result already carries. A MetadataSearchResult holds the series as a name only,
    /// so the fallback has no series identifier to report and must say so with a null rather
    /// than repeating the name into the asin field. Clients that store what they are handed
    /// otherwise write a series name into a series identifier column.
    /// </summary>
    [Trait("Name", "SearchResponseMapperSeriesFallbackTests")]
    [Trait("Category", "Api")]
    public class SearchResponseMapperSeriesFallbackTests : BaseTests
    {
        private SearchResponseMapper MapperWithNoAudibleLookup()
        {
            return new SearchResponseMapper(
                _provider.GetRequiredService<IAudiobookMetadataService>(),
                NullLogger<SearchResponseMapper>.Instance);
        }

        private async Task<JsonElement> MapAsync(MetadataSearchResult md)
        {
            var mapped = await MapperWithNoAudibleLookup()
                .MapMetadataResultToAudibleAsync(md, "us", new DefaultHttpContext());

            return JsonSerializer.SerializeToElement(mapped);
        }

        private static MetadataSearchResult SheAndAllan() => new MetadataSearchResultBuilder()
            .WithAsin("B00CQ5WAXW")
            .WithTitle("She And Allan")
            .WithAuthor("H. Rider Haggard")
            .WithSeries("Ayesha")
            .WithSeriesNumber("0")
            .Build();

        [Fact]
        public async Task SeriesFallback_ReportsNoSeriesIdentifier()
        {
            // Given a metadata result whose Audible product has no fixture
            var metadata = SheAndAllan();

            // When the result is mapped to the Audible response shape
            var element = await MapAsync(metadata);

            // Then the series fallback reports no series identifier
            var series = Assert.Single(element.GetProperty("series").EnumerateArray().ToList());
            Assert.Equal(JsonValueKind.Null, series.GetProperty("asin").ValueKind);
        }

        [Fact]
        public async Task SeriesFallback_StillCarriesTheNameAndPosition()
        {
            // Given a metadata result with a series name and position
            var metadata = SheAndAllan();

            // When the result is mapped to the Audible response shape
            var element = await MapAsync(metadata);

            // Then the series fallback keeps the name and position
            var series = Assert.Single(element.GetProperty("series").EnumerateArray().ToList());
            Assert.Equal("Ayesha", series.GetProperty("name").GetString());
            Assert.Equal("0", series.GetProperty("position").GetString());
        }

        /// <summary>
        /// The author fallback immediately above already reports a null asin for the same reason.
        /// Pinned here so the two stay consistent: if somebody ever fills one of them in from a
        /// name, this test says which convention the file follows.
        /// </summary>
        [Fact]
        public async Task AuthorFallback_AlsoReportsNoIdentifier()
        {
            // Given a metadata result with an author name
            var metadata = SheAndAllan();

            // When the result is mapped to the Audible response shape
            var element = await MapAsync(metadata);

            // Then the author fallback reports no author identifier
            var author = Assert.Single(element.GetProperty("authors").EnumerateArray().ToList());
            Assert.Equal(JsonValueKind.Null, author.GetProperty("asin").ValueKind);
            Assert.Equal("H. Rider Haggard", author.GetProperty("name").GetString());
        }

        [Fact]
        public async Task NoSeries_ReportsAnEmptySeriesList()
        {
            // Given a metadata result without a series
            var metadata = new MetadataSearchResultBuilder()
                .WithAsin("B00CQ5WAXW")
                .WithTitle("She And Allan")
                .WithAuthor("H. Rider Haggard")
                .Build();

            // When the result is mapped to the Audible response shape
            var element = await MapAsync(metadata);

            // Then the fallback series list is empty
            Assert.Empty(element.GetProperty("series").EnumerateArray().ToList());
        }

        [Theory]
        [InlineData("B00REL001")]
        [InlineData("B00REL002")]
        [InlineData("B00REL003")]
        [InlineData("B00REL004")]
        public async Task AudibleMetadata_RelativeImageUrl_DoesNotStartBackgroundDownload(string asin)
        {
            // Given Audible fixture metadata with a blank, relative, or API-relative image URL
            var metadataService = _provider.GetRequiredService<IAudiobookMetadataService>();
            var imageCache = new Mock<IImageCacheService>();
            imageCache.Setup(c => c.GetCachedImagePathAsync(asin)).ReturnsAsync((string?)null);
            var mapper = new SearchResponseMapper(
                metadataService,
                NullLogger<SearchResponseMapper>.Instance,
                imageCache.Object);

            // When the metadata result is mapped to the Audible response shape
            var mapped = await mapper.MapMetadataResultToAudibleAsync(
                new MetadataSearchResultBuilder()
                    .WithAsin(asin)
                    .WithTitle("Relative Cover")
                    .Build(),
                "us",
                new DefaultHttpContext());

            // Then the mapper serves the API image path and starts no background download
            var element = JsonSerializer.SerializeToElement(mapped);
            Assert.Equal($"/api/v1/images/{asin}", element.GetProperty("imageUrl").GetString());
            imageCache.Verify(
                c => c.DownloadAndCacheImageAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>()),
                Times.Never);
        }
    }
}
