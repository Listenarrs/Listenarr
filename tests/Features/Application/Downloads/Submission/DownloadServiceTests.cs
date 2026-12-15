using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.Metadata;

namespace Listenarr.Tests.Features.Application.Downloads.Submission
{
    public class DownloadServiceTests : BaseTests
    {
        private DownloadClientConfiguration _client = new DownloadClientConfigurationBuilder().Build();
        private Audiobook _audiobook = new AudiobookBuilder().Build();
        private Download _download = new DownloadBuilder().Build();
        private MetadataServiceMock metadataServiceMock = new MetadataServiceMock();

        public override async Task InitializeAsync()
        {
            _services.AddSingleton<IMetadataService>(metadataServiceMock);
            Init();

            await InitData();
        }

        private async Task InitData()
        {
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(Path.GetTempPath())
                .WithMetadataProcessing()
                .WithMoveFileOnCompleted()
                .Build());

            _client = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfiguration
            {
                Id = "qb-1",
                Name = "local qbit",
                Type = "qbittorrent",
                Host = "localhost",
                Port = 8080,
                IsEnabled = true
            });

            _audiobook = await CreateAudiobook();

            _download.DownloadClientId = _client.Id;
            _download.AudiobookId = _audiobook.Id;
            await _downloadRepository.AddAsync(_download);
        }

        [Fact]
        public async Task SendToDownloadClientAsync_StoresMagnetHashFallback_WhenClientReturnsNoId()
        {
            var gatewayMock = new Mock<IDownloadClientGateway>();
            gatewayMock
                .Setup(g => g.AddAsync(It.IsAny<DownloadClientConfiguration>(), It.IsAny<PreparedDownloadSubmission>(), It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new DownloadClientSubmissionResult("ABCDEF1234567890ABCDEF1234567890ABCDEF12"));
            _services.AddSingleton(gatewayMock.Object);

            var queueServiceMock = new Mock<IDownloadQueueService>();
            queueServiceMock.Setup(q => q.GetQueueAsync()).ReturnsAsync(new List<QueueItem>
            {
                new QueueItem
                {
                    Id = "tracked-1",
                    Title = "Dune - Frank Herbert [M4B]",
                    Status = "completed",
                    DownloadClient = "local qbit",
                    DownloadClientId = "qb-1",
                    DownloadClientType = "qbittorrent",
                    AddedAt = DateTime.UtcNow.AddHours(-2)
                }
            });
            _services.AddSingleton(gatewayMock.Object);

            Init();
            await InitData();

            var downloadService = _provider.GetRequiredService<DownloadService>();

            var searchResult = new SearchResult
            {
                Title = "Artemis",
                Artist = "Andy Weir",
                DownloadType = "Torrent",
                MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12&dn=Artemis",
                Size = 123456789
            };

            var downloadId = await downloadService.SendToDownloadClientAsync(searchResult, "qb-1");
            var persisted = await _downloadRepository.GetByIdAsync(downloadId);

            Assert.NotNull(persisted);
            Assert.Equal("ABCDEF1234567890ABCDEF1234567890ABCDEF12", persisted!.Metadata["ClientDownloadId"]?.ToString());
            Assert.Equal("ABCDEF1234567890ABCDEF1234567890ABCDEF12", persisted.Metadata["TorrentHash"]?.ToString());
        }

        [Fact]
        public async Task SendToDownloadClientAsync_WhenClientSubmissionFails_RemovesProvisionalDownloadAndDoesNotRecordGrab()
        {
            var gatewayMock = new Mock<IDownloadClientGateway>(MockBehavior.Strict);
            gatewayMock
                .Setup(g => g.AddAsync(
                    It.Is<DownloadClientConfiguration>(client => client.Id == "qb-1"),
                    It.IsAny<PreparedDownloadSubmission>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(new DownloadClientSubmissionException("Unable to obtain a verified hash from the torrent metadata."));

            var historyMock = new Mock<IDownloadHistoryService>(MockBehavior.Strict);
            historyMock
                .Setup(h => h.RecordDownloadFailedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()))
                .Returns(Task.CompletedTask);
            var notificationMock = new Mock<INotificationService>(MockBehavior.Strict);
            _services.AddSingleton(gatewayMock.Object);
            _services.AddSingleton(historyMock.Object);
            _services.AddSingleton(notificationMock.Object);

            Init();
            await InitData();
            var initialDownloadCount = (await _downloadRepository.GetAllAsync()).Count;
            var downloadService = _provider.GetRequiredService<DownloadService>();
            var searchResult = new SearchResult
            {
                Title = "Artemis",
                Artist = "Andy Weir",
                DownloadType = "Torrent",
                MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12",
                Size = 123456789
            };

            await Assert.ThrowsAsync<DownloadClientSubmissionException>(
                () => downloadService.SendToDownloadClientAsync(searchResult, _client.Id));

            Assert.Equal(initialDownloadCount, (await _downloadRepository.GetAllAsync()).Count);
            gatewayMock.VerifyAll();
            historyMock.Verify(
                h => h.RecordGrabbedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(),
                    It.IsAny<DownloadProtocol>(), It.IsAny<Guid?>()),
                Times.Never);
            notificationMock.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task SendToDownloadClientAsync_WhenClientRejectsSubmission_RecordsFailedAttemptInHistory()
        {
            var rejection = new DownloadClientSubmissionException("qBittorrent rejected the torrent with HTTP 409.");
            var gatewayMock = new Mock<IDownloadClientGateway>(MockBehavior.Strict);
            gatewayMock
                .Setup(g => g.AddAsync(
                    It.Is<DownloadClientConfiguration>(client => client.Id == "qb-1"),
                    It.IsAny<PreparedDownloadSubmission>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(rejection);

            var historyMock = new Mock<IDownloadHistoryService>(MockBehavior.Strict);
            historyMock
                .Setup(h => h.RecordDownloadFailedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()))
                .Returns(Task.CompletedTask);
            _services.AddSingleton(gatewayMock.Object);
            _services.AddSingleton(historyMock.Object);

            Init();
            await InitData();
            var downloadService = _provider.GetRequiredService<DownloadService>();
            var searchResult = new SearchResult
            {
                Title = "The Time Machine",
                Artist = "H. G. Wells",
                DownloadType = "Torrent",
                MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12",
                Size = 123456789
            };

            await Assert.ThrowsAsync<DownloadClientSubmissionException>(
                () => downloadService.SendToDownloadClientAsync(searchResult, _client.Id));

            historyMock.Verify(
                h => h.RecordDownloadFailedAsync(
                    It.Is<string>(id => !string.IsNullOrWhiteSpace(id)),
                    "qb-1",
                    "The Time Machine",
                    rejection.Message),
                Times.Once);
        }

        [Fact]
        public async Task SendToDownloadClientAsync_WhenClientRejectsAsDuplicate_DoesNotRecordAFailureInHistory()
        {
            // DownloadClientRejectedReleaseException means the client already holds this release,
            // most often because it also satisfies another wanted book that grabbed it first. The
            // download itself is still running, so a DownloadFailed row here would show the user a
            // red failure next to a release that is actively downloading.
            var rejection = new DownloadClientRejectedReleaseException("qBittorrent already has this release.");
            var gatewayMock = new Mock<IDownloadClientGateway>(MockBehavior.Strict);
            gatewayMock
                .Setup(g => g.AddAsync(
                    It.Is<DownloadClientConfiguration>(client => client.Id == "qb-1"),
                    It.IsAny<PreparedDownloadSubmission>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(rejection);

            // Loose, not Strict: RecordRejectedSubmissionAsync wraps the history call in a
            // try/catch that logs and swallows any exception, including one a Strict mock would
            // throw for an unexpected call. That would make this test pass whether or not the
            // production code actually skips the call. A Loose mock with an explicit setup lets
            // the call go through if it happens, so Times.Never below is a real assertion.
            var historyMock = new Mock<IDownloadHistoryService>();
            historyMock
                .Setup(h => h.RecordDownloadFailedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()))
                .Returns(Task.CompletedTask);
            _services.AddSingleton(gatewayMock.Object);
            _services.AddSingleton(historyMock.Object);

            Init();
            await InitData();
            var downloadService = _provider.GetRequiredService<DownloadService>();
            var searchResult = new SearchResult
            {
                Title = "The Time Machine",
                Artist = "H. G. Wells",
                DownloadType = "Torrent",
                MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12",
                Size = 123456789
            };

            await Assert.ThrowsAsync<DownloadClientRejectedReleaseException>(
                () => downloadService.SendToDownloadClientAsync(searchResult, _client.Id));

            historyMock.Verify(
                h => h.RecordDownloadFailedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()),
                Times.Never);
        }

        [Fact]
        public async Task SendToDownloadClientAsync_OmitsArbitraryClientMessageFromHistory()
        {
            // A durable history row must not retain arbitrary client text, even if the
            // adapter wraps it in a user-facing submission exception.
            var rawMessage = "SABnzbd error: cannot write to\n/incomplete/downloads " + new string('x', 400);
            var rejection = new DownloadClientSubmissionException(rawMessage);
            var gatewayMock = new Mock<IDownloadClientGateway>(MockBehavior.Strict);
            gatewayMock
                .Setup(g => g.AddAsync(
                    It.Is<DownloadClientConfiguration>(client => client.Id == "qb-1"),
                    It.IsAny<PreparedDownloadSubmission>(),
                    It.IsAny<CancellationToken>()))
                .ThrowsAsync(rejection);

            string? recordedMessage = null;
            var historyMock = new Mock<IDownloadHistoryService>(MockBehavior.Strict);
            historyMock
                .Setup(h => h.RecordDownloadFailedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()))
                .Callback<string, string, string, string?>((_, _, _, message) => recordedMessage = message)
                .Returns(Task.CompletedTask);
            _services.AddSingleton(gatewayMock.Object);
            _services.AddSingleton(historyMock.Object);

            Init();
            await InitData();
            var downloadService = _provider.GetRequiredService<DownloadService>();
            var searchResult = new SearchResult
            {
                Title = "The Time Machine",
                Artist = "H. G. Wells",
                DownloadType = "Torrent",
                MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12",
                Size = 123456789
            };

            await Assert.ThrowsAsync<DownloadClientSubmissionException>(
                () => downloadService.SendToDownloadClientAsync(searchResult, _client.Id));

            Assert.NotNull(recordedMessage);
            Assert.DoesNotContain("\n", recordedMessage!);
            Assert.DoesNotContain("\r", recordedMessage!);
            Assert.True(recordedMessage!.Length <= 203, $"recorded message was {recordedMessage.Length} characters");
            Assert.NotEqual(rawMessage, recordedMessage);
            Assert.Equal("Download client submission failed (DownloadClientSubmissionException).", recordedMessage);
        }


        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task RejectedSubmissionHistory_OmitsRemoteCredentialsAndPreservesStatus(bool typed)
        {
            const string marker = "synthetic-history-capability";
            var remote = new HttpRequestException("Request failed at https://fixture.invalid/" + marker,
                null, System.Net.HttpStatusCode.ServiceUnavailable);
            Exception failure = typed ? new DownloadClientSubmissionException(remote.Message, remote) : remote;
            var history = new Mock<IDownloadHistoryService>();
            string? recorded = null;
            history.Setup(h => h.RecordDownloadFailedAsync("fixture", "client", "Book", It.IsAny<string?>()))
                .Callback<string, string, string, string?>((_, _, _, message) => recorded = message)
                .Returns(Task.CompletedTask);
            var logs = new CredentialLogRecorder<DownloadService>();

            await DownloadSubmissionFailureHandler.RecordRejectedSubmissionAsync(
                "fixture", "client", "Book", failure, history.Object, logs);

            Assert.NotNull(recorded);
            Assert.DoesNotContain(marker, recorded, StringComparison.Ordinal);
            Assert.Contains("503", recorded, StringComparison.Ordinal);
            history.Verify(h => h.RecordDownloadFailedAsync("fixture", "client", "Book", It.IsAny<string?>()), Times.Once);
        }


        [Theory]
        [InlineData("The download client did not return a verified download identifier.", true)]
        [InlineData("Enable the Label plugin in Deluge before using a category, or clear the category in Listenarr.", true)]
        [InlineData("qBittorrent rejected the torrent with HTTP 409.", true)]
        [InlineData("qBittorrent rejected the torrent with HTTP 599.", true)]
        [InlineData("qBittorrent rejected the torrent with HTTP 600.", false)]
        [InlineData("qBittorrent rejected the torrent with HTTP 503. synthetic-history-capability", false)]
        [InlineData("Deluge requires a prepared torrent submission. synthetic-history-capability", false)]
        public void SubmissionHistory_OnlyRetainsExactApprovedReasons(string reason, bool approved)
        {
            var projected = DownloadSubmissionFailureDiagnostics.Describe(new DownloadClientSubmissionException(reason));
            Assert.Equal(approved ? reason : "Download client submission failed (DownloadClientSubmissionException).", projected);
        }

        [Fact]
        public async Task SendToDownloadClientAsync_WhenClientReturnsBlankExternalId_RemovesProvisionalDownloadAndDoesNotRecordGrab()
        {
            var gatewayMock = new Mock<IDownloadClientGateway>(MockBehavior.Strict);
            gatewayMock
                .Setup(g => g.AddAsync(
                    It.Is<DownloadClientConfiguration>(client => client.Id == "qb-1"),
                    It.IsAny<PreparedDownloadSubmission>(),
                    It.IsAny<CancellationToken>()))
                .ReturnsAsync(new DownloadClientSubmissionResult(string.Empty));

            var historyMock = new Mock<IDownloadHistoryService>(MockBehavior.Strict);
            historyMock
                .Setup(h => h.RecordDownloadFailedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>()))
                .Returns(Task.CompletedTask);
            var notificationMock = new Mock<INotificationService>(MockBehavior.Strict);
            _services.AddSingleton(gatewayMock.Object);
            _services.AddSingleton(historyMock.Object);
            _services.AddSingleton(notificationMock.Object);

            Init();
            await InitData();
            var initialDownloadCount = (await _downloadRepository.GetAllAsync()).Count;
            var downloadService = _provider.GetRequiredService<DownloadService>();
            var searchResult = new SearchResult
            {
                Title = "Artemis",
                Artist = "Andy Weir",
                DownloadType = "Torrent",
                MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12",
                Size = 123456789
            };

            await Assert.ThrowsAsync<DownloadClientSubmissionException>(
                () => downloadService.SendToDownloadClientAsync(searchResult, _client.Id));

            Assert.Equal(initialDownloadCount, (await _downloadRepository.GetAllAsync()).Count);
            gatewayMock.VerifyAll();
            historyMock.Verify(
                h => h.RecordGrabbedAsync(
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(),
                    It.IsAny<DownloadProtocol>(), It.IsAny<Guid?>()),
                Times.Never);
            // A blank external id leaves nothing to track, so this path records a failure too.
            // Stubbing RecordDownloadFailedAsync without asserting it would let that behaviour
            // change silently, which is what the replaced VerifyNoOtherCalls used to prevent.
            historyMock.Verify(
                h => h.RecordDownloadFailedAsync(
                    It.Is<string>(id => !string.IsNullOrWhiteSpace(id)),
                    "qb-1",
                    "Artemis",
                    "The download client did not return a verified download identifier."),
                Times.Once);
            notificationMock.VerifyNoOtherCalls();
        }

        [Fact]
        public async Task SendToDownloadClientAsync_DerivesTorrent_WhenRequestSpoofsDdl()
        {
            var gatewayMock = new Mock<IDownloadClientGateway>();
            gatewayMock
                .Setup(g => g.AddAsync(It.IsAny<DownloadClientConfiguration>(), It.IsAny<PreparedDownloadSubmission>(), It.IsAny<System.Threading.CancellationToken>()))
                .ReturnsAsync(new DownloadClientSubmissionResult("client-download-123"));
            _services.AddSingleton(gatewayMock.Object);

            Init();
            await InitData();

            var downloadService = _provider.GetRequiredService<DownloadService>();

            var searchResult = new SearchResult
            {
                Title = "Artemis",
                Artist = "Andy Weir",
                DownloadType = "DDL",
                MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12&dn=Artemis",
                Size = 123456789
            };

            var downloadId = await downloadService.SendToDownloadClientAsync(searchResult, "qb-1");
            var persisted = await _downloadRepository.GetByIdAsync(downloadId);

            Assert.NotNull(persisted);
            Assert.Equal("qb-1", persisted!.DownloadClientId);
            Assert.Equal("Torrent", persisted.Metadata["DownloadType"]?.ToString());
            gatewayMock.Verify(
                g => g.AddAsync(
                    _client,
                    It.Is<PreparedDownloadSubmission>(submission => submission is PreparedTorrentSubmission),
                    It.IsAny<CancellationToken>()),
                Times.Once);
        }

        [Fact]
        public async Task SendToDownloadClientAsync_DerivesTrustedInternetArchiveAsDdl()
        {
            var gatewayMock = new Mock<IDownloadClientGateway>();
            _services.AddSingleton(gatewayMock.Object);

            Init();
            await InitData();

            await _indexerRepository.AddAsync(new Indexer
            {
                Id = 42,
                Name = "Internet Archive",
                Url = "https://archive.org/advancedsearch.php",
                Type = "Torrent",
                Implementation = "InternetArchive",
                IsEnabled = true
            });

            var downloadService = _provider.GetRequiredService<DownloadService>();

            var searchResult = new SearchResult
            {
                Title = "Artemis",
                Artist = "Andy Weir",
                DownloadType = "DDL",
                IndexerId = 42,
                IndexerImplementation = "InternetArchive",
                TorrentUrl = "https://archive.org/download/artemis_book/artemis.m4b",
                Size = 123456789,
                Source = "Internet Archive"
            };

            var downloadId = await downloadService.SendToDownloadClientAsync(searchResult, "qb-1");
            var persisted = await _downloadRepository.GetByIdAsync(downloadId);

            Assert.NotNull(persisted);
            Assert.Equal("DDL", persisted!.DownloadClientId);
            Assert.Equal("DDL", persisted.Metadata["DownloadType"]?.ToString());
            gatewayMock.Verify(
                g => g.AddAsync(It.IsAny<DownloadClientConfiguration>(), It.IsAny<PreparedDownloadSubmission>(), It.IsAny<System.Threading.CancellationToken>()),
                Times.Never);
        }

        [Fact]
        public async Task UpdateAsync_WhenDownloadDoesNotExist_DoesNotPersistOrNotify()
        {
            var missingDownload = new DownloadBuilder()
                .WithId("missing-download")
                .WithStatus(DownloadStatus.Queued)
                .Build();

            var downloadRepository = new Mock<IDownloadRepository>(MockBehavior.Strict);
            downloadRepository
                .Setup(r => r.GetByIdAsync(missingDownload.Id))
                .ReturnsAsync((Download?)null);

            var notificationService = new Mock<INotificationService>(MockBehavior.Strict);

            _services.AddSingleton(downloadRepository.Object);
            _services.AddSingleton(notificationService.Object);
            Init();

            var downloadService = _provider.GetRequiredService<DownloadService>();

            await downloadService.UpdateAsync(missingDownload);

            downloadRepository.Verify(r => r.GetByIdAsync(missingDownload.Id), Times.Once);
            downloadRepository.Verify(r => r.UpdateAsync(It.IsAny<Download>()), Times.Never);
            notificationService.VerifyNoOtherCalls();
        }
        [Fact]
        public async Task SearchAndDownloadAsync_WhenActiveDownloadExists_ReturnsFailureAndSkipsIndexerSearch()
        {
            var searchServiceMock = new Mock<ISearchService>(MockBehavior.Strict);
            _services.AddSingleton(searchServiceMock.Object);

            Init();
            await InitData();

            var qualityProfile = await _qualityProfileRepository.AddAsync(new QualityProfileBuilder().WithName("Structured").WithStructuredDefaults().Build());
            _audiobook.QualityProfileId = qualityProfile.Id;
            _audiobook.QualityProfile = null;
            await _audiobookRepository.UpdateAsync(_audiobook);

            var downloadService = _provider.GetRequiredService<DownloadService>();

            var result = await downloadService.SearchAndDownloadAsync(_audiobook.Id);

            Assert.False(result.Success);
            searchServiceMock.Verify(
                s => s.SearchAsync(
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<List<string>?>(),
                    It.IsAny<SearchSortBy>(),
                    It.IsAny<SearchSortDirection>(),
                    It.IsAny<bool>()),
                Times.Never);
        }

        [Fact]
        public async Task SearchAndDownloadAsync_WhenSendToDownloadClientReturnsEmpty_ReturnsFailureAndDoesNotLogHistory()
        {
            var searchServiceMock = new Mock<ISearchService>();
            searchServiceMock
                .Setup(s => s.SearchAsync(
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<List<string>?>(),
                    It.IsAny<SearchSortBy>(),
                    It.IsAny<SearchSortDirection>(),
                    It.IsAny<bool>()))
                .ReturnsAsync(() =>
                {
                    // Simulate duplicate download initiated concurrently during indexer search
                    _download.Status = DownloadStatus.Downloading;
                    _downloadRepository.UpdateAsync(_download).GetAwaiter().GetResult();
                    return new List<SearchResult>
                    {
                        new SearchResult
                        {
                            Title = "Artemis",
                            Artist = "Andy Weir",
                            DownloadType = "Torrent",
                            MagnetLink = "magnet:?xt=urn:btih:ABCDEF1234567890ABCDEF1234567890ABCDEF12",
                            Size = 123456789
                        }
                    };
                });

            var historyMock = new Mock<IDownloadHistoryService>(MockBehavior.Strict);

            _services.AddSingleton(searchServiceMock.Object);
            _services.AddSingleton(historyMock.Object);

            Init();
            await InitData();

            // Clear active download state before search so pre-search check passes
            _download.Status = DownloadStatus.Completed;
            await _downloadRepository.UpdateAsync(_download);

            var qualityProfile = await _qualityProfileRepository.AddAsync(new QualityProfileBuilder().WithName("Structured").WithStructuredDefaults().Build());
            _audiobook.QualityProfileId = qualityProfile.Id;
            _audiobook.QualityProfile = null;
            await _audiobookRepository.UpdateAsync(_audiobook);

            var downloadService = _provider.GetRequiredService<DownloadService>();

            var result = await downloadService.SearchAndDownloadAsync(_audiobook.Id);

            searchServiceMock.Verify(
                s => s.SearchAsync(
                    It.IsAny<string>(),
                    It.IsAny<string?>(),
                    It.IsAny<List<string>?>(),
                    It.IsAny<SearchSortBy>(),
                    It.IsAny<SearchSortDirection>(),
                    It.IsAny<bool>()),
                Times.Once);
            Assert.False(result.Success);
            Assert.True(string.IsNullOrEmpty(result.DownloadId));
            historyMock.VerifyNoOtherCalls();
        }
    }
}
