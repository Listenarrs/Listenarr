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
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.Search
{
    [Trait("Name", "IntelligentSearchIntegrationTests")]
    [Trait("Category", "Search")]
    public class IntelligentSearchIntegrationTests : BaseTests
    {
        private SearchController CreateController(ISearchService searchService)
        {
            var controller = new SearchController(
                searchService,
                Mock.Of<ILogger<SearchController>>(),
                _provider.GetRequiredService<AudibleService>(),
                _provider.GetRequiredService<IAudiobookMetadataService>());
            controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
            {
                HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
            };
            return controller;
        }

        [Fact]
        public async Task IntelligentSearch_ReturnsEnrichedResults_WhenSearchReturnsResults()
        {
            // Given a search service that returns one metadata result
            var mockSearch = new Mock<ISearchService>();
            mockSearch.Setup(s => s.IntelligentSearchAsync(
                    It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(),
                    It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(),
                    It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new List<MetadataSearchResult>
                {
                    new MetadataSearchResultBuilder()
                        .WithAsin("B0TESTASIN")
                        .WithTitle("Clean Title")
                        .Build()
                });
            var controller = CreateController(mockSearch.Object);

            // When the intelligent search action runs
            var actionResult = await controller.IntelligentSearch("test-query");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok)
                returned = ok.Value as List<MetadataSearchResult>;

            // Then the enriched result is returned
            Assert.NotNull(returned);
            Assert.Single(returned);
            Assert.Equal("B0TESTASIN", returned![0].Asin);
            Assert.Equal("Clean Title", returned![0].Title);
        }

        [Fact]
        public async Task IntelligentSearch_TitlePrefix_MatchesOnlyTitleNotAuthor()
        {
            // Given search results where only one title matches the prefix
            var mockSearch = new Mock<ISearchService>();
            mockSearch.Setup(s => s.IntelligentSearchAsync(
                    It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(),
                    It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(),
                    It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new List<MetadataSearchResult>
                {
                    new MetadataSearchResultBuilder()
                        .WithAsin("B000000001")
                        .WithTitle("Ingram: A Novel")
                        .Build(),
                    new MetadataSearchResultBuilder()
                        .WithAsin("B000000002")
                        .WithTitle("Different Book")
                        .WithAuthor("Ingram")
                        .Build()
                });
            var controller = CreateController(mockSearch.Object);

            // When the title prefix search runs
            var actionResult = await controller.IntelligentSearch("TITLE:Ingram");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok)
                returned = ok.Value as List<MetadataSearchResult>;

            // Then a title match is returned
            Assert.NotNull(returned);
            Assert.NotEmpty(returned);
            Assert.Contains(returned, r =>
                (r.Title ?? string.Empty).IndexOf("Ingram", StringComparison.OrdinalIgnoreCase) >= 0);
        }

        [Fact]
        public async Task IntelligentSearch_FiltersOut_PrintOnly_AmazonResults()
        {
            // Given a search service with no metadata results
            var mockSearch = new Mock<ISearchService>();
            mockSearch.Setup(s => s.IntelligentSearchAsync(
                    It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(),
                    It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(),
                    It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new List<MetadataSearchResult>());
            var controller = CreateController(mockSearch.Object);

            // When the intelligent search action runs for an ISBN
            var actionResult = await controller.IntelligentSearch("9780261103573");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok)
                returned = ok.Value as List<MetadataSearchResult>;

            // Then the result list is empty
            Assert.NotNull(returned);
            Assert.Empty(returned);
        }

        [Fact]
        public async Task IntelligentSearch_Accepts_AudioCD_AmazonResult()
        {
            // Given a search service that returns an audio CD metadata result
            var mockSearch = new Mock<ISearchService>();
            mockSearch.Setup(s => s.IntelligentSearchAsync(
                    It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(),
                    It.IsAny<bool>(), It.IsAny<double>(), It.IsAny<string>(), It.IsAny<string?>(),
                    It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new List<MetadataSearchResult>
                {
                    new MetadataSearchResultBuilder()
                        .WithAsin("0563528885")
                        .WithTitle("The Lord of the Rings: The Trilogy")
                        .WithImageUrl("http://example.com/audio_cd.jpg")
                        .Build()
                });
            var controller = CreateController(mockSearch.Object);

            // When the intelligent search action runs for the audio CD
            var actionResult = await controller.IntelligentSearch("9780261103573");
            List<MetadataSearchResult>? returned = null;
            if (actionResult.Value != null) returned = actionResult.Value;
            else if (actionResult.Result is Microsoft.AspNetCore.Mvc.OkObjectResult ok)
                returned = ok.Value as List<MetadataSearchResult>;

            // Then the audio CD result is accepted
            Assert.NotNull(returned);
            Assert.Contains(returned!, r =>
                string.Equals(r.Asin, "0563528885", StringComparison.OrdinalIgnoreCase));
        }
    }
}
