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

namespace Listenarr.Tests.Features.Application.Metadata.Audible
{
    [Trait("Name", "AudibleServiceSeriesLookupTests")]
    [Trait("Category", "AudibleService")]
    [Trait("Third-Party", "Audible")]
    public class AudibleServiceSeriesLookupTests : BaseTests
    {
        // Audible's keyword search for a "Dungeon Crawler..." name answers with the products of the
        // "Dungeon Crawler Carl" series (B0937JMKYV) and of a "Dungeon Crawler Carl Companion"
        // series (Fixtures/Audible/dungeon-crawler-carl-products.json).
        private const string DungeonCrawlerCarlAsin = "B0937JMKYV";

        [Fact]
        [Trait("Method", "LookupSeriesAsync")]
        public async Task LookupSeriesAsync_RequestedNameOnlyContainsAudibleSeriesName_ReturnsNull()
        {
            var service = _provider.GetRequiredService<AudibleService>();

            var series = await service.LookupSeriesAsync("Dungeon Crawler Carl Audio Immersion Tunnel", "us");

            Assert.Null(series);
        }

        [Fact]
        [Trait("Method", "LookupSeriesAsync")]
        public async Task LookupSeriesAsync_AudibleSeriesNamesOnlyContainRequestedName_ReturnsNull()
        {
            var service = _provider.GetRequiredService<AudibleService>();

            var series = await service.LookupSeriesAsync("Dungeon Crawler", "us");

            Assert.Null(series);
        }

        [Theory]
        [Trait("Method", "LookupSeriesAsync")]
        [InlineData("Dungeon Crawler Carl")]
        [InlineData("dungeon crawler carl")]
        [InlineData("Dungeon-Crawler  Carl")]
        [InlineData("Dungeon Crawler Carl.")]
        public async Task LookupSeriesAsync_RequestedNameMatchesAudibleSeriesName_ReturnsThatSeries(string seriesName)
        {
            var service = _provider.GetRequiredService<AudibleService>();

            var series = await service.LookupSeriesAsync(seriesName, "us");

            Assert.NotNull(series);
            Assert.Equal(DungeonCrawlerCarlAsin, series.Asin);
            Assert.Equal("Dungeon Crawler Carl", series.Name);
        }

        [Theory]
        [Trait("Method", "SearchSeriesByNameAsync")]
        [InlineData("Dungeon Crawler")]
        [InlineData("Dungeon Crawler Carl Audio Immersion Tunnel")]
        public async Task SearchSeriesByNameAsync_PartialNameMatch_StillListsTheSeries(string seriesName)
        {
            var service = _provider.GetRequiredService<AudibleService>();

            var result = await service.SearchSeriesByNameAsync(seriesName, "us");

            var items = Assert.IsType<List<SeriesLookupItem>>(result);
            Assert.Contains(items, item => item.Asin == DungeonCrawlerCarlAsin);
        }

        [Theory]
        [Trait("Method", "SelectExactSeriesMatch")]
        [InlineData("Dungeon Crawler Carl", "Dungeon Crawler Carl")]
        [InlineData("DUNGEON CRAWLER CARL", "Dungeon Crawler Carl")]
        [InlineData(" Dungeon-Crawler  Carl ", "Dungeon Crawler Carl")]
        [InlineData("Dungeon Crawler Carl.", "Dungeon Crawler Carl")]
        [InlineData("Les Miserables", "Les Misérables")]
        [InlineData("Les Misérables", "Les Miserables")]
        [InlineData("Straße", "Strasse")]
        [InlineData("ＤＣＣ", "DCC")]
        public void SelectExactSeriesMatch_NamesDifferOnlyInCaseDiacriticsPunctuationSpacingOrWidth_ReturnsCandidate(
            string requestedName,
            string candidateName)
        {
            var candidate = new SeriesLookupItem { Asin = "B000000001", Name = candidateName, Region = "us" };

            var match = AudibleSeriesWorkflow.SelectExactSeriesMatch([candidate], requestedName, "us");

            Assert.Same(candidate, match);
        }

        [Theory]
        [Trait("Method", "SelectExactSeriesMatch")]
        [InlineData("Dungeon Crawler Carl Audio Immersion Tunnel", "Dungeon Crawler Carl")]
        [InlineData("Dungeon Crawler", "Dungeon Crawler Carl")]
        [InlineData("The Expanse", "Expanse")]
        [InlineData("...", "...")]
        [InlineData("Йод", "Иод")]
        [InlineData("किताब", "कताब")]
        [InlineData("𠮷野家", "野家")]
        public void SelectExactSeriesMatch_NamesDifferInLetters_ReturnsNull(string requestedName, string candidateName)
        {
            var candidate = new SeriesLookupItem { Asin = "B000000001", Name = candidateName, Region = "us" };

            var match = AudibleSeriesWorkflow.SelectExactSeriesMatch([candidate], requestedName, "us");

            Assert.Null(match);
        }

        [Fact]
        [Trait("Method", "SelectExactSeriesMatch")]
        public void SelectExactSeriesMatch_SeveralExactMatches_ReturnsFirstWithAsin()
        {
            var partial = new SeriesLookupItem { Asin = "B000000001", Name = "Dungeon Crawler Carl Companion", Region = "us" };
            var exactWithoutAsin = new SeriesLookupItem { Asin = null, Name = "Dungeon Crawler Carl", Region = "us" };
            var firstExactWithAsin = new SeriesLookupItem { Asin = DungeonCrawlerCarlAsin, Name = "dungeon crawler carl", Region = "us" };
            var laterExactWithAsin = new SeriesLookupItem { Asin = "B000000002", Name = "Dungeon Crawler Carl", Region = "us" };

            var match = AudibleSeriesWorkflow.SelectExactSeriesMatch(
                [partial, exactWithoutAsin, firstExactWithAsin, laterExactWithAsin],
                "Dungeon Crawler Carl",
                "us");

            Assert.Same(firstExactWithAsin, match);
        }

        [Fact]
        [Trait("Method", "SelectExactSeriesMatch")]
        public void SelectExactSeriesMatch_OnlyExactMatchHasNoAsin_ReturnsItRatherThanPartialMatchWithAsin()
        {
            var partialWithAsin = new SeriesLookupItem { Asin = "B000000001", Name = "Dungeon Crawler Carl Companion", Region = "us" };
            var exactWithoutAsin = new SeriesLookupItem { Asin = null, Name = "Dungeon Crawler Carl", Region = "us" };

            var match = AudibleSeriesWorkflow.SelectExactSeriesMatch(
                [partialWithAsin, exactWithoutAsin],
                "Dungeon Crawler Carl",
                "us");

            Assert.Same(exactWithoutAsin, match);
        }

        [Fact]
        [Trait("Method", "GetSeriesByAsinAsync")]
        public async Task GetSeriesByAsinAsync_ProductWithTitle_ReturnsIt()
        {
            var service = _provider.GetRequiredService<AudibleService>();

            // Fixtures/Audible/B0C6B525PQ.json
            var series = await service.GetSeriesByAsinAsync("B0C6B525PQ", "us");

            Assert.NotNull(series);
            Assert.Equal("B0C6B525PQ", series.Asin);
            Assert.Equal("Tanar of Pellucidar", series.Name);
        }

        [Fact]
        [Trait("Method", "GetSeriesByAsinAsync")]
        public async Task GetSeriesByAsinAsync_ProductWithoutTitle_ReturnsNull()
        {
            var service = _provider.GetRequiredService<AudibleService>();

            // Fixtures/Audible/BNOTITLE01.json: a product record with a blank title.
            var series = await service.GetSeriesByAsinAsync("BNOTITLE01", "us");

            Assert.Null(series);
        }
    }
}
