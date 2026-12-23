/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as
 * published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version.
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
        private const string UnknownAuthor = "Unknown Author";

        [Fact]
        public async Task TrySearchAsync_Author_FetchesCatalogueOnce_AndReturnsAllResultsInOrder()
        {
            // Given a fixture-backed author catalogue of 127 books
            var workflow = CreateWorkflow(_provider.GetRequiredService<AudibleService>());

            // When the author is searched with a candidate limit of 10
            var results = await workflow.TrySearchAsync("AUTHOR", Author, null, null, 10, "de", "de");

            // Then every catalogue entry comes back in order
            Assert.NotNull(results);
            Assert.Equal(127, results!.Count);
            Assert.Equal(
                Enumerable.Range(1, 127).Select(i => $"B00ELF{i:D4}"),
                results.Select(result => result.Asin));
        }

        [Fact]
        public async Task TrySearchAsync_Author_ReturnsNull_WhenCatalogueIsNull()
        {
            // Given an author with no provider fixture
            var workflow = CreateWorkflow(_provider.GetRequiredService<AudibleService>());

            // When the author is searched
            var results = await workflow.TrySearchAsync("AUTHOR", UnknownAuthor, null, null, 10, "de", null);

            // Then no results are returned
            Assert.Null(results);
        }

        [Fact]
        public async Task TrySearchAsync_Author_ReturnsNull_WhenCatalogueThrows()
        {
            // Given an Audible service whose provider request fails
            using var httpClient = new HttpClient(new ThrowingHttpMessageHandler());
            var audible = new AudibleService(httpClient, NullLogger<AudibleService>.Instance);
            var workflow = CreateWorkflow(audible);

            // When the author is searched
            var results = await workflow.TrySearchAsync("AUTHOR", Author, null, null, 10, "de", null);

            // Then no results are returned
            Assert.Null(results);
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

        private sealed class ThrowingHttpMessageHandler : HttpMessageHandler
        {
            protected override Task<HttpResponseMessage> SendAsync(
                HttpRequestMessage request,
                CancellationToken cancellationToken) =>
                throw new HttpRequestException("audible unavailable", null, HttpStatusCode.ServiceUnavailable);
        }
    }
}
