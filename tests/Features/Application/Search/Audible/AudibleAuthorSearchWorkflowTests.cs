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
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Search.Audible
{
    [Trait("Area", "Search")]
    [Trait("Name", "AudibleAuthorSearchWorkflowTests")]
    [Trait("Category", "Search")]
    public class AudibleAuthorSearchWorkflowTests : BaseTests
    {
        private const string Author = "Elfie Donnelly";

        [Fact]
        public async Task TrySearchAsync_Author_FetchesCatalogueOnce_AndReturnsAllResultsInOrder()
        {
            using var httpClient = new HttpClient();
            var audible = new Mock<AudibleService>(httpClient, NullLogger<AudibleService>.Instance);
            var catalog = Enumerable.Range(1, 127)
                .Select(i => new AudibleSearchResult
                {
                    Asin = $"B{i:000}",
                    Title = $"Folge {i}",
                    Language = "de"
                })
                .ToList();
            audible
                .Setup(s => s.GetAuthorCatalogAsync(Author, "de", "de"))
                .ReturnsAsync(new AudibleSearchResponse { Results = catalog, TotalResults = catalog.Count });

            var workflow = CreateWorkflow(audible.Object);

            var results = await workflow.TrySearchAsync("AUTHOR", Author, null, null, 10, "de", "de");

            Assert.NotNull(results);
            Assert.Equal(127, results!.Count);
            Assert.Equal(catalog.Select(c => c.Asin), results.Select(r => r.Asin));
            audible.Verify(s => s.GetAuthorCatalogAsync(Author, "de", "de"), Times.Once);
            audible.Verify(
                s => s.SearchByAuthorAsync(It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<string?>()),
                Times.Never);
        }

        [Fact]
        public async Task TrySearchAsync_Author_ReturnsNull_WhenCatalogueIsNull()
        {
            using var httpClient = new HttpClient();
            var audible = new Mock<AudibleService>(httpClient, NullLogger<AudibleService>.Instance);
            audible
                .Setup(s => s.GetAuthorCatalogAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()))
                .ReturnsAsync((AudibleSearchResponse?)null);

            var workflow = CreateWorkflow(audible.Object);

            var results = await workflow.TrySearchAsync("AUTHOR", Author, null, null, 10, "de", null);

            Assert.Null(results);
            audible.Verify(s => s.GetAuthorCatalogAsync(Author, "de", null), Times.Once);
        }

        [Fact]
        public async Task TrySearchAsync_Author_ReturnsNull_WhenCatalogueThrows()
        {
            using var httpClient = new HttpClient();
            var audible = new Mock<AudibleService>(httpClient, NullLogger<AudibleService>.Instance);
            audible
                .Setup(s => s.GetAuthorCatalogAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()))
                .ThrowsAsync(new HttpRequestException("audible unavailable"));

            var workflow = CreateWorkflow(audible.Object);

            var results = await workflow.TrySearchAsync("AUTHOR", Author, null, null, 10, "de", null);

            Assert.Null(results);
            audible.Verify(s => s.GetAuthorCatalogAsync(Author, "de", null), Times.Once);
        }

        private static AudibleAuthorSearchWorkflow CreateWorkflow(AudibleService audibleService)
        {
            var collector = new AudibleAuthorPageCollector(audibleService, NullLogger<AudibleAuthorPageCollector>.Instance);
            var converters = new MetadataConverters(Mock.Of<IImageCacheService>(), NullLogger<MetadataConverters>.Instance);
            return new AudibleAuthorSearchWorkflow(
                audibleService,
                collector,
                converters,
                NullLogger<AudibleAuthorSearchWorkflow>.Instance);
        }
    }
}
