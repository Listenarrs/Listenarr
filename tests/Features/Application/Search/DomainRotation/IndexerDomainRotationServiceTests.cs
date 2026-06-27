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
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Search.DomainRotation
{
    [Trait("Area", "Search")]
    [Trait("Name", "IndexerDomainRotationServiceTests")]
    [Trait("Category", "DomainRotation")]
    public class IndexerDomainRotationServiceTests : BaseTests
    {
        private readonly Mock<IApplicationSettingsRepository> _settingsRepo;
        private readonly Mock<IIndexerRotationWriter> _writer;
        private readonly Mock<IDomainReachabilityChecker> _checker;
        private readonly IndexerDomainRotationService _sut;

        private readonly ApplicationSettings _defaultSettings = new()
        {
            EnableIndexerDomainRotation = true,
        };

        public IndexerDomainRotationServiceTests()
        {
            _settingsRepo = new Mock<IApplicationSettingsRepository>();
            _writer = new Mock<IIndexerRotationWriter>();
            _writer.Setup(w => w.TryRotateAsync(It.IsAny<Indexer>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);
            _checker = new Mock<IDomainReachabilityChecker>();

            _settingsRepo
                .Setup(r => r.GetAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(_defaultSettings);

            _sut = new IndexerDomainRotationService(
                _settingsRepo.Object,
                _writer.Object,
                _checker.Object,
                NullLogger<IndexerDomainRotationService>.Instance);
        }

        [Fact]
        [Trait("Scenario", "CurrentHostReachable_NoChange")]
        public async Task EnsureReachable_CurrentHostReachable_ReturnsNoChange()
        {
            // Given
            var indexer = new IndexerBuilder()
                .WithImplementation("AudioBookBay")
                .WithUrl("https://audiobookbay.se/")
                .WithEnabled()
                .Build();

            _checker
                .Setup(c => c.IsReachableAsync("https", "audiobookbay.se", It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.False(result.Changed);
            Assert.Null(result.NewHost);
            _writer.Verify(r => r.TryRotateAsync(It.IsAny<Indexer>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<CancellationToken>()), Times.Never);
        }

        [Fact]
        [Trait("Scenario", "CurrentUnreachable_SecondCandidateReachable_Rotates")]
        public async Task EnsureReachable_CurrentUnreachable_RotatesToFirstWorkingMirror()
        {
            // Given
            var indexer = new IndexerBuilder()
                .WithImplementation("AudioBookBay")
                .WithUrl("https://audiobookbay.se/")
                .WithEnabled()
                .Build();

            // current host down
            _checker
                .Setup(c => c.IsReachableAsync("https", "audiobookbay.se", It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);
            // first seed (audiobookbay.lu) up
            _checker
                .Setup(c => c.IsReachableAsync("https", "audiobookbay.lu", It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.True(result.Changed);
            Assert.Equal("audiobookbay.lu", result.NewHost);
            Assert.Equal("https://audiobookbay.se/", indexer.Url);
            _writer.Verify(r => r.TryRotateAsync(indexer, _defaultSettings.Version, "https://audiobookbay.lu/", It.IsAny<CancellationToken>()), Times.Once);
        }

        [Fact]
        [Trait("Scenario", "AllCandidatesUnreachable_NoChange")]
        public async Task EnsureReachable_AllCandidatesUnreachable_ReturnsNoChange()
        {
            // Given
            var indexer = new IndexerBuilder()
                .WithImplementation("AnnasArchive")
                .WithUrl("https://annas-archive.org/")
                .WithEnabled()
                .Build();

            _checker
                .Setup(c => c.IsReachableAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.False(result.Changed);
            Assert.Null(result.NewHost);
            Assert.Contains("no working mirror", result.Reason);
            _writer.Verify(r => r.TryRotateAsync(It.IsAny<Indexer>(), It.IsAny<int>(), It.IsAny<string>(), It.IsAny<CancellationToken>()), Times.Never);
        }

        [Fact]
        [Trait("Scenario", "RotationDisabledInSettings_NoOp")]
        public async Task EnsureReachable_RotationDisabled_ReturnsNoOp()
        {
            // Given
            _settingsRepo
                .Setup(r => r.GetAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(new ApplicationSettings { EnableIndexerDomainRotation = false });

            var indexer = new IndexerBuilder()
                .WithImplementation("AudioBookBay")
                .WithUrl("https://audiobookbay.se/")
                .WithEnabled()
                .Build();

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.False(result.Changed);
            _checker.Verify(
                c => c.IsReachableAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<CancellationToken>()),
                Times.Never);
        }

        [Fact]
        [Trait("Scenario", "NonCatalogImplementation_NoOp")]
        public async Task EnsureReachable_NonCatalogImplementation_ReturnsNoOp()
        {
            // Given
            var indexer = new IndexerBuilder()
                .WithImplementation("Custom")
                .WithUrl("https://example.com/")
                .WithEnabled()
                .Build();

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.False(result.Changed);
            _checker.Verify(
                c => c.IsReachableAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<CancellationToken>()),
                Times.Never);
        }

        [Fact]
        [Trait("Scenario", "IndexerDisabled_NoOp")]
        public async Task EnsureReachable_IndexerDisabled_ReturnsNoOp()
        {
            // Given
            var indexer = new IndexerBuilder()
                .WithImplementation("AudioBookBay")
                .WithUrl("https://audiobookbay.se/")
                .WithDisabled()
                .Build();

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.False(result.Changed);
            _checker.Verify(
                c => c.IsReachableAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<CancellationToken>()),
                Times.Never);
        }

        [Fact]
        [Trait("Scenario", "UserOverridesIncludedInCandidates")]
        public async Task EnsureReachable_UserOverridesIncluded_TriesOverrideHost()
        {
            // Given — current down, all seeds down, override host up
            _settingsRepo
                .Setup(r => r.GetAsync(It.IsAny<CancellationToken>()))
                .ReturnsAsync(new ApplicationSettings
                {
                    EnableIndexerDomainRotation = true,
                    IndexerMirrorOverridesJson = """{"AnnasArchive": ["annas-archive.xyz"]}""",
                });

            var indexer = new IndexerBuilder()
                .WithImplementation("AnnasArchive")
                .WithUrl("https://annas-archive.org/")
                .WithEnabled()
                .Build();

            _checker
                .Setup(c => c.IsReachableAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);
            _checker
                .Setup(c => c.IsReachableAsync("https", "annas-archive.xyz", It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.True(result.Changed);
            Assert.Equal("annas-archive.xyz", result.NewHost);
        }

        [Fact]
        [Trait("Scenario", "CandidateResolution_DeduplicatesCurrentHost")]
        public async Task EnsureReachable_CurrentHostInSeeds_NotTestedTwice()
        {
            // Given — audiobookbay.lu is the current host AND appears in seeds
            var indexer = new IndexerBuilder()
                .WithImplementation("AudioBookBay")
                .WithUrl("https://audiobookbay.lu/")
                .WithEnabled()
                .Build();

            _checker
                .Setup(c => c.IsReachableAsync("https", "audiobookbay.lu", It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);
            // second seed up
            _checker
                .Setup(c => c.IsReachableAsync("https", "audiobookbay.se", It.IsAny<CancellationToken>()))
                .ReturnsAsync(true);

            // When
            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            // Then
            Assert.True(result.Changed);
            // audiobookbay.lu tested exactly once (as current), not again as a candidate
            _checker.Verify(
                c => c.IsReachableAsync("https", "audiobookbay.lu", It.IsAny<CancellationToken>()),
                Times.Once);
        }

        [Theory]
        [InlineData("https://custom.example/", "", "{}")]
        [InlineData("https://audiobookbay.se/custom", "", "{}")]
        [InlineData("https://audiobookbay.se:8181", "", "{}")]
        [InlineData("https://audiobookbay.se/?token=demo", "", "{}")]
        [InlineData("https://user@audiobookbay.se/", "", "{}")]
        [InlineData("http://audiobookbay.se/", "", "{}")]
        [InlineData("https://audiobookbay.se/", "example", "{}")]
        [InlineData("https://audiobookbay.se/", "", "{\"custom\":true}")]
        public async Task CustomOrAuthenticatedUrlsRemainUntouched(string url, string key, string extras)
        {
            var indexer = new IndexerBuilder().WithImplementation("AudioBookBay").WithUrl(url).WithApiKey(key).Build();
            indexer.AdditionalSettings = extras;

            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            Assert.False(result.Changed);
            Assert.Equal(url, indexer.Url);
            Assert.Empty(_checker.Invocations);
            Assert.Empty(_writer.Invocations);
        }

        [Theory]
        [InlineData("localhost")]
        [InlineData("127.0.0.1")]
        [InlineData("internal.local")]
        [InlineData("mirror.example/path")]
        [InlineData("mirror.example:8080")]
        [InlineData("https://mirror.example")]
        [InlineData("mirror.example?search=x")]
        [InlineData("user@mirror.example")]
        [InlineData("not a hostname.example")]
        [InlineData("mirror.example.")]
        [InlineData("mirror..example")]
        [InlineData(null)]
        public void RejectsNonHostOverrides(string? value)
        {
            Assert.False(IndexerMirrorCatalog.IsMirrorHost(value));
        }

        [Fact]
        public async Task InvalidOrDuplicateOverrideCannotRedirectOrRepeatAProbe()
        {
            _defaultSettings.IndexerMirrorOverridesJson = """
                {"audiobookbay":[null, "oops/path", "localhost", "AudioBookBay.SE", "HOST.example", "host.example"]}
                """;
            var indexer = new IndexerBuilder().WithImplementation("AudioBookBay").WithUrl("https://audiobookbay.se/").Build();

            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            Assert.False(result.Changed);
            var probes = _checker.Invocations.Select(i => (string)i.Arguments[1]).ToArray();
            Assert.Equal("audiobookbay.se", probes[0]);
            Assert.Equal("host.example", probes[^1]);
            Assert.Equal(IndexerMirrorCatalog.Seeds["AudioBookBay"].Count + 1, probes.Length);
            Assert.Equal(probes.Length, probes.Distinct(StringComparer.OrdinalIgnoreCase).Count());
        }

        [Theory]
        [InlineData("{")]
        [InlineData("null")]
        [InlineData("""{"AudioBookBay":null}""")]
        public async Task MalformedOverrideDoesNotDisableCatalog(string value)
        {
            _defaultSettings.IndexerMirrorOverridesJson = value;
            var indexer = new IndexerBuilder().WithImplementation("AudioBookBay").WithUrl("https://audiobookbay.se/").Build();
            _checker.Setup(c => c.IsReachableAsync("https", "audiobookbay.lu", It.IsAny<CancellationToken>())).ReturnsAsync(true);

            Assert.True((await _sut.EnsureReachableAsync(indexer, CancellationToken.None)).Changed);
        }

        [Fact]
        public async Task StaleWriteCannotReportSuccessOrMutateTheCaller()
        {
            var indexer = new IndexerBuilder().WithImplementation("AudioBookBay").WithUrl("https://audiobookbay.se/").Build();
            _checker.Setup(c => c.IsReachableAsync("https", "audiobookbay.lu", It.IsAny<CancellationToken>())).ReturnsAsync(true);
            _writer.Setup(w => w.TryRotateAsync(indexer, It.IsAny<int>(), It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(false);

            var result = await _sut.EnsureReachableAsync(indexer, CancellationToken.None);

            Assert.False(result.Changed);
            Assert.Equal("https://audiobookbay.se/", indexer.Url);
            Assert.Single(_writer.Invocations);
        }

        [Fact]
        public async Task CancellationAfterSuccessfulProbePreventsWrite()
        {
            using var stop = new CancellationTokenSource();
            var indexer = new IndexerBuilder().WithImplementation("AudioBookBay").WithUrl("https://audiobookbay.se/").Build();
            _checker.Setup(c => c.IsReachableAsync("https", "audiobookbay.lu", It.IsAny<CancellationToken>()))
                .Callback(stop.Cancel)
                .ReturnsAsync(true);

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => _sut.EnsureReachableAsync(indexer, stop.Token));

            Assert.Empty(_writer.Invocations);
        }
    }
}
