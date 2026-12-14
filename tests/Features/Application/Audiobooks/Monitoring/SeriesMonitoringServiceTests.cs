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

namespace Listenarr.Tests.Features.Application.Audiobooks.Monitoring
{
    [Trait("Name", "SeriesMonitoringServiceTests")]
    [Trait("Category", "SeriesMonitoringService")]
    public class SeriesMonitoringServiceTests : BaseTests
    {
        private readonly Mock<ISeriesCatalogService> _seriesCatalogService = new();
        private readonly Mock<ILibraryAddService> _libraryAddService = new();
        private readonly Mock<IImageCacheService> _imageCacheService = new();

        [Fact]
        public async Task MonitorSeriesAsync_PersistsSeriesAndAddsOnlyMissingBooksForSelectedLanguage()
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));
            await AddDefaultQualityProfileAsync();

            await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithTitle("The Final Empire")
                .WithAuthor("Brandon Sanderson")
                .WithSeries("Mistborn")
                .WithMonitored()
                .Build());

            _seriesCatalogService
                .Setup(service => service.GetCatalogAsync(
                    "Mistborn",
                    "uk",
                    500,
                    null,
                    true,
                    null,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Mistborn", "SERIES123")
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithTitle("The Final Empire")
                        .WithAuthor("Brandon Sanderson")
                        .WithLanguage("en-us")
                        .WithSeries("Mistborn", "1")
                        .Build())
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("BOOK2")
                        .WithTitle("The Well of Ascension")
                        .WithAuthor("Brandon Sanderson")
                        .WithLanguage("english")
                        .WithSeries("Mistborn", "2")
                        .Build())
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("BOOK3")
                        .WithTitle("Held der Zeiten")
                        .WithAuthor("Brandon Sanderson")
                        .WithLanguage("de")
                        .WithSeries("Mistborn", "3")
                        .Build())
                    .Build());

            _libraryAddService
                .Setup(service => service.AddToLibraryAsync(
                    It.Is<LibraryAddOperationRequest>(request =>
                        request.Metadata.Title == "The Well of Ascension" &&
                        request.Monitored &&
                        request.HistorySource == "SeriesMonitoring"),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new LibraryAddOperationResult
                {
                    Added = true,
                    Message = "Audiobook added to library successfully",
                    Audiobook = new AudiobookBuilder()
                        .WithTitle("The Well of Ascension")
                        .WithAuthor("Brandon Sanderson")
                        .WithSeries("Mistborn")
                        .WithMonitored()
                        .Build()
                });

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = "Mistborn",
                Region = "uk",
                Language = "english"
            });

            // Then
            Assert.NotNull(result.MonitoredSeries);
            Assert.True(result.SyncResult.Succeeded);
            Assert.Equal(1, result.SyncResult.AddedCount);
            Assert.Equal(1, result.SyncResult.ExistingCount);
            Assert.Equal(0, result.SyncResult.FailedCount);
            Assert.Equal("SERIES123", result.MonitoredSeries!.SeriesAsin);
            Assert.Equal("uk", result.MonitoredSeries.Region);
            Assert.Equal("english", result.MonitoredSeries.Language);
            Assert.NotNull(result.MonitoredSeries.LastSuccessfulSyncAt);

            _libraryAddService.Verify(service => service.AddToLibraryAsync(
                    It.IsAny<LibraryAddOperationRequest>(),
                    It.IsAny<CancellationToken>()),
                Times.Once);

            var monitoredSeriesRepository = _provider.GetRequiredService<IMonitoredSeriesRepository>();
            var storedSeries = Assert.Single(await monitoredSeriesRepository.GetAllAsync());
            Assert.Equal("Mistborn", storedSeries.SeriesName);
            Assert.Equal("mistborn", storedSeries.SeriesNameNormalized);
            Assert.Equal("SERIES123", storedSeries.SeriesAsin);
        }

        [Fact]
        public async Task MonitorSeriesAsync_PersistsTitleFolderInBasePath()
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_imageCacheService.Object));
            await AddDefaultQualityProfileAsync();

            var rootPath = FileService.GetTempDirectory("series-monitoring-library");

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithFolderNamingPattern("{Author}/{Series}/{Title}")
                .Build());

            var root = await AddAuthorizedRootAsync(rootPath);
            root.IsDefault = true;
            await _rootFolderRepository.UpdateAsync(root);

            _seriesCatalogService
                .Setup(service => service.GetCatalogAsync(
                    "Dungeon Crawler Carl",
                    "us",
                    500,
                    null,
                    true,
                    null,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Dungeon Crawler Carl", "SERIES123")
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("BOOK123")
                        .WithTitle("This Inevitable Ruin")
                        .WithAuthor("Matt Dinniman")
                        .WithLanguage("english")
                        .WithSeries("Dungeon Crawler Carl", "7", "SERIES123")
                        .Build())
                    .Build());

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = "Dungeon Crawler Carl",
                Region = "us",
                Language = "english"
            });

            // Then
            Assert.True(
                result.SyncResult.Succeeded,
                result.SyncResult.ErrorMessage);
            Assert.Equal(1, result.SyncResult.AddedCount);

            var storedAudiobook = Assert.Single(await _audiobookRepository.GetAllAsync());
            Assert.Equal(
                Path.Join(rootPath, "Matt Dinniman", "Dungeon Crawler Carl", "This Inevitable Ruin"),
                storedAudiobook.BasePath);
        }

        [Fact]
        public async Task MonitorSeriesAsync_StoresAddedBookAsinWithTheRegionOfTheMonitor()
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_imageCacheService.Object));
            await AddDefaultQualityProfileAsync();

            _seriesCatalogService
                .Setup(service => service.GetCatalogAsync(
                    "Barsoom",
                    "uk",
                    500,
                    null,
                    true,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Barsoom", "B007D0J4H0")
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("B01BKS3DPE")
                        .WithTitle("The Gods of Mars")
                        .WithAuthor("Edgar Rice Burroughs")
                        .WithLanguage("english")
                        .Build())
                    .Build());

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = "Barsoom",
                Region = "uk",
                Language = "english"
            });

            // Then
            Assert.True(result.SyncResult.Succeeded, result.SyncResult.ErrorMessage);
            Assert.Equal(1, result.SyncResult.AddedCount);

            var storedAudiobook = await _audiobookRepository.GetByAsinAsync("B01BKS3DPE");
            Assert.NotNull(storedAudiobook);
            var asinIdentifier = Assert.Single(
                storedAudiobook!.ExternalIdentifiers!,
                identifier => identifier.Type == AudiobookExternalIdentifierType.Asin);
            Assert.Equal("B01BKS3DPE", asinIdentifier.ValueNormalized);
            Assert.Equal("uk", asinIdentifier.Region);
        }

        [Fact]
        public async Task MonitorSeriesAsync_MapsEverySeriesEntryToAMembershipWithItsAsin()
        {
            var metadata = await CaptureAddedBookMetadataAsync("Ayesha", "B01E633FQM", new AudibleSearchResultBuilder()
                .WithAsin("B00CQ5WAXW")
                .WithTitle("She And Allan")
                .WithAuthor("H. Rider Haggard")
                .WithLanguage("english")
                .WithSeries("Ayesha", "0", "B01E633FQM")
                .WithSeries("Allan Quatermain", null, "B01F5TL5K4")
                .Build());

            Assert.NotNull(metadata.SeriesMemberships);
            Assert.Collection(
                metadata.SeriesMemberships!,
                first =>
                {
                    Assert.Equal("Ayesha", first.SeriesName);
                    Assert.Equal("0", first.SeriesNumber);
                    Assert.Equal("B01E633FQM", first.SeriesAsin);
                    Assert.True(first.IsPrimary);
                    Assert.Equal(0, first.SortOrder);
                },
                second =>
                {
                    Assert.Equal("Allan Quatermain", second.SeriesName);
                    Assert.Null(second.SeriesNumber);
                    Assert.Equal("B01F5TL5K4", second.SeriesAsin);
                    Assert.False(second.IsPrimary);
                    Assert.Equal(1, second.SortOrder);
                });

            Assert.Equal("Ayesha", metadata.Series);
            Assert.Equal("0", metadata.SeriesNumber);
        }

        [Fact]
        public async Task MonitorSeriesAsync_LeavesSeriesFieldsUnsetWhenCatalogBookHasNoSeries()
        {
            var metadata = await CaptureAddedBookMetadataAsync("Barsoom", "B007D0J4H0", new AudibleSearchResultBuilder()
                .WithAsin("B01BKS3DPE")
                .WithTitle("The Gods of Mars")
                .WithAuthor("Edgar Rice Burroughs")
                .WithLanguage("english")
                .Build());

            Assert.Null(metadata.SeriesMemberships);
            Assert.Null(metadata.Series);
            Assert.Null(metadata.SeriesNumber);
        }

        [Fact]
        public async Task MonitorSeriesAsync_KeepsSeriesMembershipWhenCatalogEntryHasNoAsin()
        {
            var metadata = await CaptureAddedBookMetadataAsync("Barsoom", "B007D0J4H0", new AudibleSearchResultBuilder()
                .WithAsin("B01BKS3DPE")
                .WithTitle("The Gods of Mars")
                .WithAuthor("Edgar Rice Burroughs")
                .WithLanguage("english")
                .WithSeries("Barsoom", "2", "   ")
                .Build());

            var membership = Assert.Single(metadata.SeriesMemberships!);
            Assert.Equal("Barsoom", membership.SeriesName);
            Assert.Equal("2", membership.SeriesNumber);
            Assert.Null(membership.SeriesAsin);
            Assert.True(membership.IsPrimary);
            Assert.Equal("Barsoom", metadata.Series);
            Assert.Equal("2", metadata.SeriesNumber);
        }

        [Fact]
        public async Task SyncSeriesAsync_CatalogIsTheStoredSeries_AddsItsMissingBooks()
        {
            // Given
            var monitoredSeries = await AddMonitoredAlchemySeriesAsync();
            SetupAlchemyCatalog("b0cb7xhpth");
            SetupLibraryAddSucceeds();

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.SyncSeriesAsync(monitoredSeries.Id);

            // Then
            Assert.True(result.Succeeded, result.ErrorMessage);
            Assert.Equal(1, result.AddedCount);
            _seriesCatalogService.Verify(
                catalog => catalog.GetCatalogAsync("Alchemy", "us", 500, null, true, "B0CB7XHPTH", It.IsAny<CancellationToken>()),
                Times.Once);
            var stored = Assert.Single(await _provider.GetRequiredService<IMonitoredSeriesRepository>().GetAllAsync());
            Assert.Null(stored.LastError);
            Assert.NotNull(stored.LastSuccessfulSyncAt);
        }

        [Fact]
        public async Task SyncSeriesAsync_CatalogIsAnotherSeries_AddsNothingAndKeepsTheStoredAsin()
        {
            // Given: the catalog answers for another series than the stored ASIN names.
            var monitoredSeries = await AddMonitoredAlchemySeriesAsync();
            SetupAlchemyCatalog("B0DBKW5CDM");
            SetupLibraryAddSucceeds();

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.SyncSeriesAsync(monitoredSeries.Id);

            // Then
            Assert.False(result.Succeeded);
            Assert.Equal(0, result.AddedCount);
            Assert.Contains("B0DBKW5CDM", result.ErrorMessage);
            _libraryAddService.Verify(
                add => add.AddToLibraryAsync(It.IsAny<LibraryAddOperationRequest>(), It.IsAny<CancellationToken>()),
                Times.Never);
            var stored = Assert.Single(await _provider.GetRequiredService<IMonitoredSeriesRepository>().GetAllAsync());
            Assert.Equal("B0CB7XHPTH", stored.SeriesAsin);
            Assert.Equal(result.ErrorMessage, stored.LastError);
            Assert.NotNull(stored.LastCheckedAt);
            Assert.Null(stored.LastSuccessfulSyncAt);
        }

        [Theory]
        [InlineData("not-an-asin")]
        [InlineData("B0CB7XHPT")]
        [InlineData("B0CB7XHPTH1")]
        public async Task MonitorSeriesAsync_MalformedAsin_IsIgnored(string asin)
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));
            await AddDefaultQualityProfileAsync();

            _seriesCatalogService
                .Setup(catalog => catalog.GetCatalogAsync("Alchemy", "us", 500, null, true, null, It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Alchemy")
                    .Build());

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = "Alchemy",
                Asin = asin,
                Region = "us",
                Language = "english"
            });

            // Then
            Assert.True(result.SyncResult.Succeeded, result.SyncResult.ErrorMessage);
            Assert.Null(result.MonitoredSeries!.SeriesAsin);
            var stored = Assert.Single(await _provider.GetRequiredService<IMonitoredSeriesRepository>().GetAllAsync());
            Assert.Null(stored.SeriesAsin);
        }

        private async Task<MonitoredSeries> AddMonitoredAlchemySeriesAsync()
        {
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));
            var profile = await _qualityProfileRepository.AddAsync(
                new QualityProfileBuilder().WithName("Standard").Build());
            return await _provider.GetRequiredService<IMonitoredSeriesRepository>().UpsertAsync(new MonitoredSeries
            {
                SeriesName = "Alchemy",
                SeriesNameNormalized = "alchemy",
                SeriesAsin = "B0CB7XHPTH",
                Region = "us",
                Language = "english",
                QualityProfileId = profile.Id
            });
        }

        private void SetupAlchemyCatalog(string catalogSeriesAsin)
        {
            _seriesCatalogService
                .Setup(catalog => catalog.GetCatalogAsync("Alchemy", "us", 500, null, true, "B0CB7XHPTH", It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Alchemy", catalogSeriesAsin)
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("ALCHEMY01")
                        .WithTitle("Alchemy, Book 1")
                        .WithAuthor("Author A")
                        .WithLanguage("english")
                        .WithSeries("Alchemy", "1", catalogSeriesAsin)
                        .Build())
                    .Build());
        }

        private void SetupLibraryAddSucceeds()
        {
            _libraryAddService
                .Setup(add => add.AddToLibraryAsync(It.IsAny<LibraryAddOperationRequest>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(new LibraryAddOperationResult
                {
                    Added = true,
                    Audiobook = new AudiobookBuilder().WithTitle("Alchemy, Book 1").Build()
                });
        }

        [Fact]
        public async Task MonitorSeriesAsync_PassesRequestedSeriesAsinToCatalog()
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));
            await AddDefaultQualityProfileAsync();

            _seriesCatalogService
                .Setup(catalog => catalog.GetCatalogAsync("Alchemy", "us", 500, null, true, "B0CB7XHPTH", It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Alchemy", "B0CB7XHPTH")
                    .Build());

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = "Alchemy",
                Asin = "B0CB7XHPTH",
                Region = "us",
                Language = "english"
            });

            // Then
            Assert.True(result.SyncResult.Succeeded, result.SyncResult.ErrorMessage);
            Assert.Equal("B0CB7XHPTH", result.MonitoredSeries!.SeriesAsin);
        }

        private async Task<AudibleBookMetadata> CaptureAddedBookMetadataAsync(
            string seriesName,
            string seriesAsin,
            AudibleSearchResult catalogBook)
        {
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));
            await AddDefaultQualityProfileAsync();

            _seriesCatalogService
                .Setup(service => service.GetCatalogAsync(
                    seriesName,
                    "us",
                    500,
                    null,
                    true,
                    null,
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries(seriesName, seriesAsin)
                    .WithBook(catalogBook)
                    .Build());

            AudibleBookMetadata? addedMetadata = null;
            _libraryAddService
                .Setup(service => service.AddToLibraryAsync(
                    It.IsAny<LibraryAddOperationRequest>(),
                    It.IsAny<CancellationToken>()))
                .Callback<LibraryAddOperationRequest, CancellationToken>(
                    (request, _) => addedMetadata = request.Metadata)
                .ReturnsAsync(new LibraryAddOperationResult
                {
                    Added = true,
                    Message = "Audiobook added to library successfully",
                    Audiobook = new AudiobookBuilder()
                        .WithTitle(catalogBook.Title!)
                        .WithAuthor(catalogBook.Authors![0].Name!)
                        .WithMonitored()
                        .Build()
                });

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            var result = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = seriesName,
                Region = "us",
                Language = "english"
            });

            Assert.Equal(1, result.SyncResult.AddedCount);
            Assert.NotNull(addedMetadata);
            return addedMetadata!;
        }

        [Fact]
        public async Task MonitorSeriesAsync_WithoutAnyQualityProfile_IsRejected()
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var exception = await Assert.ThrowsAsync<ArgumentException>(() => service.MonitorSeriesAsync(
                new MonitorSeriesRequest { Name = "Mistborn", Region = "us", Language = "english" }));

            // Then
            Assert.Contains("quality profile is required", exception.Message);
            var monitoredSeriesRepository = _provider.GetRequiredService<IMonitoredSeriesRepository>();
            Assert.Empty(await monitoredSeriesRepository.GetAllAsync());
            _libraryAddService.Verify(add => add.AddToLibraryAsync(
                    It.IsAny<LibraryAddOperationRequest>(),
                    It.IsAny<CancellationToken>()),
                Times.Never);
        }

        [Fact]
        public async Task MonitorSeriesAsync_RetainsSelectedProfileAndUsesItForAdditions()
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));
            await AddDefaultQualityProfileAsync();
            var selectedProfile = await _qualityProfileRepository.AddAsync(
                new QualityProfileBuilder().WithName("Lossless").Build());

            _seriesCatalogService
                .Setup(catalog => catalog.GetCatalogAsync("Mistborn", "us", 500, null, true, It.IsAny<string>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Mistborn", "SERIES123")
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("BOOK2")
                        .WithTitle("The Well of Ascension")
                        .WithAuthor("Brandon Sanderson")
                        .WithLanguage("english")
                        .WithSeries("Mistborn", "2")
                        .Build())
                    .Build());
            _libraryAddService
                .Setup(add => add.AddToLibraryAsync(It.IsAny<LibraryAddOperationRequest>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(new LibraryAddOperationResult
                {
                    Added = true,
                    Audiobook = new AudiobookBuilder().WithTitle("The Well of Ascension").Build()
                });

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = "Mistborn",
                Region = "us",
                Language = "english",
                QualityProfileId = selectedProfile.Id
            });
            // A later re-monitor without a profile keeps the stored choice.
            var again = await service.MonitorSeriesAsync(new MonitorSeriesRequest
            {
                Name = "Mistborn",
                Region = "us",
                Language = "english"
            });

            // Then
            Assert.True(result.SyncResult.Succeeded);
            Assert.Equal(selectedProfile.Id, result.MonitoredSeries!.QualityProfileId);
            Assert.Equal(selectedProfile.Id, again.MonitoredSeries!.QualityProfileId);
            _libraryAddService.Verify(add => add.AddToLibraryAsync(
                    It.Is<LibraryAddOperationRequest>(request => request.QualityProfileId == selectedProfile.Id),
                    It.IsAny<CancellationToken>()),
                Times.Exactly(2));
        }

        [Fact]
        public async Task SyncSeriesAsync_QualityProfileRejection_ReportsFailure()
        {
            // Given
            Init(services => services
                .WithSingleton(_seriesCatalogService.Object)
                .WithSingleton(_libraryAddService.Object));
            var profile = await _qualityProfileRepository.AddAsync(
                new QualityProfileBuilder().WithName("Standard").Build());
            var profileError = $"Quality profile with ID {profile.Id} does not exist. Select a valid quality profile.";
            var monitoredSeriesRepository = _provider.GetRequiredService<IMonitoredSeriesRepository>();
            var monitoredSeries = await monitoredSeriesRepository.UpsertAsync(new MonitoredSeries
            {
                SeriesName = "Mistborn",
                SeriesNameNormalized = "mistborn",
                Region = "us",
                Language = "english",
                QualityProfileId = profile.Id
            });

            _seriesCatalogService
                .Setup(catalog => catalog.GetCatalogAsync("Mistborn", "us", 500, null, true, null, It.IsAny<CancellationToken>()))
                .ReturnsAsync(new SeriesCatalogFetchResultBuilder()
                    .WithSeries("Mistborn", "SERIES123")
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("BOOK2")
                        .WithTitle("The Well of Ascension")
                        .WithAuthor("Brandon Sanderson")
                        .WithLanguage("english")
                        .Build())
                    .WithBook(new AudibleSearchResultBuilder()
                        .WithAsin("BOOK3")
                        .WithTitle("The Hero of Ages")
                        .WithAuthor("Brandon Sanderson")
                        .WithLanguage("english")
                        .Build())
                    .Build());
            _libraryAddService
                .Setup(add => add.AddToLibraryAsync(It.IsAny<LibraryAddOperationRequest>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(new LibraryAddOperationResult
                {
                    ValidationFailed = true,
                    ValidationCode = LibraryAddValidationCodes.QualityProfileInvalid,
                    ValidationField = "qualityProfileId",
                    ValidationMessage = profileError,
                    Message = profileError
                });

            var service = _provider.GetRequiredService<ISeriesMonitoringService>();

            // When
            var result = await service.SyncSeriesAsync(monitoredSeries.Id);

            // Then
            Assert.False(result.Succeeded);
            Assert.Equal(0, result.AddedCount);
            Assert.Equal(1, result.FailedCount);
            Assert.Equal(profileError, result.ErrorMessage);
            var stored = Assert.Single(await monitoredSeriesRepository.GetAllAsync());
            Assert.Null(stored.LastSuccessfulSyncAt);
            Assert.Equal(profileError, stored.LastError);
            _libraryAddService.Verify(add => add.AddToLibraryAsync(
                    It.IsAny<LibraryAddOperationRequest>(),
                    It.IsAny<CancellationToken>()),
                Times.Once);
        }

        private async Task AddDefaultQualityProfileAsync()
        {
            var profile = new QualityProfileBuilder().WithName("Standard").Build();
            profile.IsDefault = true;
            await _qualityProfileRepository.AddAsync(profile);
        }
    }
}
