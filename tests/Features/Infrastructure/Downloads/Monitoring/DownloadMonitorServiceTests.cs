using System.Net;
using System.Reflection;
using Listenarr.Domain.Downloads.Exceptions;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;

namespace Listenarr.Tests.Features.Infrastructure.Downloads.Monitoring
{
    [Trait("Name", "DownloadMonitorServiceTests")]
    [Trait("Category", "DownloadMonitorService")]
    public class DownloadMonitorServiceTests : BaseTests
    {
        private DownloadMonitorService downloadMonitorService = null!;
        private MethodInfo monitorDownloadsAsync = null!;
        private DownloadClientConfiguration client = null!;
        private DownloadClientConfiguration disabledClient = null!;

        public override async Task InitializeAsync()
        {
            downloadMonitorService = _provider.GetRequiredService<DownloadMonitorService>();
            var method = typeof(DownloadMonitorService).GetMethod("MonitorDownloadsAsync", BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.NotNull(method);

            monitorDownloadsAsync = method;

            client = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithType("mock")
                .WithName("Mock")
                .Build());

            disabledClient = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithType("mock")
                .WithName("Mock")
                .WithDisabled()
                .Build());
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_NoDownload_NoResult()
        {
            var downloads = await _downloadRepository.GetAllAsync();
            Assert.Empty(downloads);

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            downloads = await _downloadRepository.GetAllAsync();
            Assert.Empty(downloads);

            var downloadProcessingJobService = _provider.GetRequiredService<IDownloadProcessingJobService>();
            var job = await downloadProcessingJobService.GetNextJobAsync();
            Assert.Null(job);
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_CompletedStaysCompleted()
        {
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithCompletedStatus(DateTime.UtcNow)
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Completed, download.Status);

            var downloadProcessingJobService = _provider.GetRequiredService<IDownloadProcessingJobService>();
            var job = await downloadProcessingJobService.GetNextJobAsync();
            Assert.Null(job);

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Completed, download.Status);
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_DownloadingBecomesCompleted()
        {
            // This test alone polls in a tight loop on the real clock and asserts completion,
            // so it needs the completion stability window out of the way. Stated here rather
            // than for the whole class, since every other test in this file leaves the
            // repository's single settings row for its own save.
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithoutCompletionStabilityWindow()
                .Build());

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("1")
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Downloading, download.Status);
            Assert.True(download.Progress > 50);

            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Downloading, download.Status);
            Assert.True(download.Progress > 80);

            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Completed, download.Status);
            Assert.True(download.Progress >= 100);

            var downloadProcessingJobService = _provider.GetRequiredService<IDownloadProcessingJobService>();
            var job = await downloadProcessingJobService.GetNextJobAsync();
            Assert.NotNull(job);
            Assert.Equal(download.Id, job.DownloadId);
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_LiveSnapshot_RemovesEligibleOrphanedDownload()
        {
            var orphan = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("orphaned-download")
                .WithDownloading(0)
                .WithExternalId("missing-client-id")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(client)
                .Build());
            var present = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("present-download")
                .WithDownloading(0)
                .WithExternalId("1")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            Assert.Null(await _downloadRepository.GetByIdAsync(orphan.Id));
            Assert.NotNull(await _downloadRepository.GetByIdAsync(present.Id));
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_LiveSnapshot_RemovesOldActiveClientDownloadWithoutExternalId()
        {
            var unlinked = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("unlinked-download")
                .WithDownloading(0)
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            Assert.Null(await _downloadRepository.GetByIdAsync(unlinked.Id));
        }

        [Theory]
        [Trait("Method", "MonitorDownloadsAsync")]
        [InlineData(503, null)]
        [InlineData(null, "{not json")]
        public async Task MonitorDownloadsAsync_QbittorrentFullQueueFailure_KeepsActiveDownload(int? fullQueueStatus, string? fullQueueBody)
        {
            // The ID-filtered monitor poll succeeds, then the full-queue request used by
            // orphan cleanup fails. That failure must reach the poller as a failure, not as
            // a live empty snapshot that terminalizes the tracked download.
            var qbittorrentClient = await SaveQbittorrentClientAsync();
            var apiMock = _provider.GetRequiredService<QbittorrentApiMock>();
            apiMock.InfoResponseOverride = """
            [
                {
                    "hash": "abcdef",
                    "name": "Book",
                    "progress": 0.5,
                    "size": 1000,
                    "downloaded": 500,
                    "state": "downloading"
                }
            ]
            """;
            apiMock.FullQueueStatusCode = fullQueueStatus is { } status ? (HttpStatusCode)status : null;
            apiMock.FullQueueResponseOverride = fullQueueBody;
            var tracked = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("tracked-download")
                .WithDownloading(0)
                .WithExternalId("abcdef")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(qbittorrentClient)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            var persisted = await _downloadRepository.GetByIdAsync(tracked.Id);
            Assert.NotNull(persisted);
            Assert.Equal(DownloadStatus.Downloading, persisted.Status);
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_QbittorrentLiveEmptyQueue_RemovesSoleOrphanedDownload()
        {
            // The sole active torrent was deleted in qBittorrent: both requests succeed and
            // return an empty list, so cleanup must remove the stranded record.
            var qbittorrentClient = await SaveQbittorrentClientAsync();
            var apiMock = _provider.GetRequiredService<QbittorrentApiMock>();
            apiMock.InfoResponseOverride = "[]";
            var orphan = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("sole-orphan")
                .WithDownloading(0)
                .WithExternalId("abcdef")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(qbittorrentClient)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            Assert.Null(await _downloadRepository.GetByIdAsync(orphan.Id));
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_TrackedTorrentMovedToOtherCategory_KeepsDownload()
        {
            // The torrent moved out of the configured category, so the category-scoped
            // full snapshot is empty while the torrent is still in qBittorrent. The
            // tracked lookup ignores the category and keeps the record.
            var qbittorrentClient = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithHost("localhost")
                .WithPort(443)
                .WithSsl()
                .WithUsername("admin")
                .WithPassword("admin")
                .WithType("qbittorrent")
                .WithName("qBittorrent")
                .WithSettings("category", "audiobooks")
                .Build());
            var apiMock = _provider.GetRequiredService<QbittorrentApiMock>();
            apiMock.InfoResponseOverride = """
            [
                {
                    "hash": "abcdef",
                    "name": "Book",
                    "progress": 0.5,
                    "size": 1000,
                    "downloaded": 500,
                    "state": "downloading",
                    "category": "movies"
                }
            ]
            """;
            apiMock.CategoryFilteredResponseOverride = "[]";
            var tracked = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("recategorized-download")
                .WithDownloading(0)
                .WithExternalId("abcdef")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(qbittorrentClient)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            var persisted = await _downloadRepository.GetByIdAsync(tracked.Id);
            Assert.NotNull(persisted);
            Assert.Equal(DownloadStatus.Downloading, persisted.Status);
            Assert.Contains(apiMock.RequestHistory, request =>
                request.RequestUri.AbsolutePath.EndsWith("/torrents/info", StringComparison.Ordinal) &&
                !request.RequestUri.Query.Contains("category=", StringComparison.Ordinal));
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_TrackedLookupFailure_SkipsOrphanCleanup()
        {
            var adapter = _provider.GetServices<IDownloadClientAdapter>().OfType<DownloadCLientAdapterMock>().Single();
            adapter.TrackedQueueException = new DownloadClientAdapterPollingException("tracked lookup failed");
            var orphanCandidate = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithId("unconfirmed-orphan")
                .WithDownloading(0)
                .WithExternalId("missing-client-id")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            Assert.Equal(1, adapter.TrackedQueueRequestCount);
            Assert.NotNull(await _downloadRepository.GetByIdAsync(orphanCandidate.Id));
        }


        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task MonitorDownloadsAsync_PollFailureRetainsDownloadWithoutLoggingRemoteDetails(bool timeout)
        {
            const string marker = "synthetic-poll-credential";
            var adapter = _provider.GetServices<IDownloadClientAdapter>().OfType<DownloadCLientAdapterMock>().Single();
            var failure = new HttpRequestException(marker, new Exception(marker), HttpStatusCode.ServiceUnavailable);
            adapter.FilteredQueueException = timeout
                ? new TaskCanceledException(marker, failure)
                : new DownloadClientAdapterPollingException(marker, failure);
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("1")
                .WithDownloadClientConfiguration(client)
                .Build());
            var logs = new CredentialLogRecorder<DownloadMonitorProcessor>();
            var processor = new DownloadMonitorProcessor(
                _provider.GetRequiredService<IServiceScopeFactory>(),
                _provider.GetRequiredService<IDownloadPushService>(),
                _provider.GetRequiredService<TimeProvider>(), logs);

            await processor.RunCycleAsync(CancellationToken.None);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            Assert.True(processor._nextClientPoll.ContainsKey(client.Id));
            logs.AssertNoCredentials(marker);
            Assert.Contains(logs.Lines, line => line.Contains("HttpStatus = 503", StringComparison.Ordinal));
        }

        private Task<DownloadClientConfiguration> SaveQbittorrentClientAsync() =>
            _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithHost("localhost")
                .WithPort(443)
                .WithSsl()
                .WithUsername("admin")
                .WithPassword("admin")
                .WithType("qbittorrent")
                .WithName("qBittorrent")
                .Build());

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_OrphanCleanup_DoesNotRunEveryCycle()
        {
            var adapter = _provider.GetServices<IDownloadClientAdapter>()
                .OfType<DownloadCLientAdapterMock>()
                .Single();
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("1")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            Assert.Equal(2, adapter.FilteredQueueRequestCount);
            Assert.Equal(1, adapter.FullSnapshotQueueRequestCount);
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_OrphanCleanup_RunsAgainAfterThrottleInterval()
        {
            var timeProvider = new MutableTimeProvider(DateTimeOffset.UtcNow);
            Init(services => services.WithSingleton<TimeProvider>(timeProvider));
            downloadMonitorService = _provider.GetRequiredService<DownloadMonitorService>();
            client = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithType("mock")
                .WithName("Mock")
                .Build());
            var adapter = _provider.GetServices<IDownloadClientAdapter>()
                .OfType<DownloadCLientAdapterMock>()
                .Single();
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("1")
                .WithStartDate(DateTime.UtcNow.AddMinutes(-10))
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            timeProvider.Advance(TimeSpan.FromMinutes(9));
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            timeProvider.Advance(TimeSpan.FromMinutes(1).Add(TimeSpan.FromSeconds(1)));
            downloadMonitorService.ScheduleNextClientPoll(client, -100);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            Assert.Equal(3, adapter.FilteredQueueRequestCount);
            Assert.Equal(2, adapter.FullSnapshotQueueRequestCount);
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_RespectSchedulingInterval()
        {
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("1")
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Downloading, download.Status);
            Assert.True(download.Progress == 10);

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);
            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Downloading, download.Status);
            Assert.True(download.Progress == 10);

            var downloadProcessingJobService = _provider.GetRequiredService<IDownloadProcessingJobService>();
            var job = await downloadProcessingJobService.GetNextJobAsync();
            Assert.Null(job);
        }

        [Fact]
        [Trait("Method", "MonitorDownloadsAsync")]
        public async Task MonitorDownloadsAsync_DisabledClientDownload_DoesNotUpdate()
        {
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("DISABLED_1")
                .WithDownloadClientConfiguration(disabledClient)
                .Build());
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("DISABLED_2")
                .WithDownloadClientConfiguration(disabledClient)
                .Build());
            await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithDownloading(0)
                .WithExternalId("1")
                .WithDownloadClientConfiguration(client)
                .Build());

            await downloadMonitorService.MonitorDownloadsAsync(CancellationToken.None);

            var downloads = await _downloadRepository.GetAllAsync();
            Assert.Equal(3, downloads.Count);

            foreach (Download download in downloads)
            {
                if (download.DownloadClientId == client.Id)
                {
                    Assert.Equal(10, download.Progress);
                }
                else
                {
                    Assert.Equal(0, download.Progress);
                    Assert.Equal(DownloadStatus.Downloading, download.Status);
                }
            }

            var downloadProcessingJobService = _provider.GetRequiredService<IDownloadProcessingJobService>();
            var job = await downloadProcessingJobService.GetNextJobAsync();
            Assert.Null(job);
        }

        [Fact]
        public void OnDownloadFailed_Nzbget_DoesNotRemoveClientHistory_WhenFailedHandlingEnabled()
        {
            var client = new DownloadClientConfiguration
            {
                Id = "nzbget-1",
                Type = "nzbget"
            };

            Assert.False(DownloadMonitorProcessor.ShouldRemoveFailedClientItem(client));
        }

        [Fact]
        public void OnDownloadFailed_Qbittorrent_RemovesFailedClientItem_WhenFailedHandlingEnabled()
        {
            var client = new DownloadClientConfiguration
            {
                Id = "qbittorrent-1",
                Type = "qbittorrent"
            };

            Assert.True(DownloadMonitorProcessor.ShouldRemoveFailedClientItem(client));
        }

        [Fact]
        public void OnDownloadFailed_NzbgetMoveFailure_SuppressesImmediateAutoSearch()
        {
            var client = new DownloadClientConfiguration
            {
                Id = "nzbget-1",
                Type = "nzbget"
            };
            var download = new DownloadBuilder().Build();
            download.Metadata["ClientFailureReason"] = "FAILURE/MOVE";

            Assert.True(DownloadMonitorProcessor.ShouldSuppressFailedDownloadAutoSearch(
                client,
                download,
                "NZBGet failed during post-processing or final move."));
        }

        [Fact]
        public void OnDownloadFailed_NzbgetUnpackFailure_AllowsImmediateAutoSearch()
        {
            var client = new DownloadClientConfiguration
            {
                Id = "nzbget-1",
                Type = "nzbget"
            };
            var download = new DownloadBuilder().Build();
            download.Metadata["ClientFailureReason"] = "FAILURE/UNPACK";

            Assert.False(DownloadMonitorProcessor.ShouldSuppressFailedDownloadAutoSearch(
                client,
                download,
                "NZBGet failed while unpacking."));
        }

        [Fact]
        [Trait("Method", "OnDownloadFailed")]
        public async Task OnDownloadFailed_WithFailedDownloadHandlingOff_WritesNoBlocklistEntry()
        {
            // A blocklist entry is durable state with no expiry and, before the delete endpoints,
            // no way out at all. Writing one while the operator has failed-download handling
            // switched off accumulates permanent bans that nothing in the UI hints at.
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithoutFailedDownloadHandling()
                .Build());

            var download = await AddFailedDownloadAsync("handling-off");
            await InvokeOnDownloadFailedAsync(download);

            var blocklist = _provider.GetRequiredService<IBlocklistService>();
            Assert.Empty(await blocklist.GetForAudiobookAsync(download.AudiobookId!.Value));
        }

        [Fact]
        [Trait("Method", "OnDownloadFailed")]
        public async Task OnDownloadFailed_WithFailedDownloadHandlingOn_WritesTheBlocklistEntry()
        {
            // The control for the test above. Without it, a BlockAsync that had stopped being
            // called at all, or an identity that came back null, would read as a pass there.
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithFailedDownloadHandling()
                .Build());

            var download = await AddFailedDownloadAsync("handling-on");
            await InvokeOnDownloadFailedAsync(download);

            var blocklist = _provider.GetRequiredService<IBlocklistService>();
            var entry = Assert.Single(await blocklist.GetForAudiobookAsync(download.AudiobookId!.Value));
            Assert.Equal("The Failing Listing", entry.Title);
        }


        [Fact]
        public async Task OnDownloadFailed_RemoteErrorIsNotPersistedInHistoryOrBlocklist()
        {
            const string marker = "synthetic-monitor-history-capability";
            var logs = new CredentialLogRecorder<DownloadHistoryService>();
            Init(builder => builder.WithScoped<IDownloadHistoryService, DownloadHistoryService>()
                .WithSingleton<ILogger<DownloadHistoryService>>(logs));
            await InitializeAsync();
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithFailedDownloadHandling().Build());
            var download = await AddFailedDownloadAsync("credential-failure");
            await InvokeOnDownloadFailedAsync(download, "Remote failure at https://fixture.invalid/" + marker);

            var history = _provider.GetRequiredService<IHistoryRepository>();
            var entry = Assert.Single(await history.GetByCorrelationIdAsync(download.Id.ToUpperInvariant()),
                item => item.EventType == HistoryEvents.DownloadFailed);
            var blocklist = _provider.GetRequiredService<IBlocklistService>();
            var blocked = Assert.Single(await blocklist.GetForAudiobookAsync(download.AudiobookId!.Value));
            Assert.DoesNotContain(marker, entry.Error ?? string.Empty, StringComparison.Ordinal);
            Assert.Equal("Download failed in client. Check the download client for details.", entry.Error);
            Assert.Equal(entry.Error, blocked.Reason);
            logs.AssertNoCredentials(marker);
        }

        private async Task<Download> AddFailedDownloadAsync(string id)
        {
            var audiobook = await CreateAudiobook();
            var download = new DownloadBuilder()
                .WithId(id)
                .WithStatus(DownloadStatus.Failed)
                .WithTitle("The Failing Listing")
                .WithAudiobook(audiobook)
                .WithDownloadClientConfiguration(client)
                .Build();
            // The builder sets no external id, so the client-removal branch below the gate stays
            // out of this.
            download.Metadata[ReleaseIdentity.MetadataKey] =
                ReleaseIdentity.For("ABCDEF1234567890ABCDEF1234567890ABCDEF12", null, null, null)!;
            return await _downloadRepository.AddAsync(download);
        }

        private async Task InvokeOnDownloadFailedAsync(Download download, string error = "simulated client failure")
        {
            // The failure handling lives on the processor rather than on the hosted service, and
            // the only public route to it is a whole poll cycle against a mock client that would
            // have to be persuaded to report a failure. Reflection keeps the test about the one
            // branch it is asking after, the way MonitorDownloadsAsync is reached above.
            var processor = _provider.GetRequiredService<IDownloadMonitorProcessor>();
            var method = processor.GetType().GetMethod(
                "OnDownloadFailed",
                BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.NotNull(method);
            await (Task)method.Invoke(
                processor,
                [download, client, error, CancellationToken.None])!;
        }

        private sealed class MutableTimeProvider(DateTimeOffset currentTime) : TimeProvider
        {
            public override DateTimeOffset GetUtcNow() => currentTime;

            public void Advance(TimeSpan value) => currentTime = currentTime.Add(value);
        }
    }
}
