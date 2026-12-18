using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Downloads.Queue
{
    [Trait("Name", "DownloadOrphanCleanupServiceTests")]
    [Trait("Category", "DownloadOrphanCleanupService")]
    public sealed class DownloadOrphanCleanupServiceTests : BaseTests
    {
        private Mock<IAppMetricsService> _metricsMock = null!;

        public override async Task InitializeAsync()
        {
            _metricsMock = new Mock<IAppMetricsService>();
            Init(services => services.WithSingleton<IAppMetricsService>(_metricsMock.Object));

            await base.InitializeAsync();
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_RemovesOldActiveNonDdlDownloadWithoutExternalId()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "missing-external-id",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10));
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, [new QueueItem { Id = "other-live-item" }]),
                [new QueueItem { Id = "other-live-item" }],
                [download]);

            Assert.Null(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment("download.orphan.unlinked_removed", 1), Times.Once);
            _metricsMock.Verify(m => m.Increment("download.orphan.removed", It.IsAny<double>()), Times.Never);
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_DoesNotRemoveDdlDownloadWithoutExternalId()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "ddl-download",
                clientId: "DDL",
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10));
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, [new QueueItem { Id = "other-live-item" }]),
                [new QueueItem { Id = "other-live-item" }],
                [download]);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_DoesNotRemoveRecentNonDdlDownloadWithoutExternalId()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "recent-download",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-1));
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, [new QueueItem { Id = "other-live-item" }]),
                [new QueueItem { Id = "other-live-item" }],
                [download]);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_RemovesIdlessDownloadWhenLiveSnapshotIsEmpty()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "empty-snapshot-download",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10));
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, []),
                [],
                [download]);

            Assert.Null(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment("download.orphan.unlinked_removed", 1), Times.Once);
            _metricsMock.Verify(m => m.Increment("download.orphan.removed", It.IsAny<double>()), Times.Never);
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_RemovesOnlyTrackedDownloadWhenLiveSnapshotIsEmpty()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "sole-active-orphan",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10),
                metadata: new Dictionary<string, object>
                {
                    ["ClientDownloadId"] = "deleted-in-client"
                });
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, []),
                [],
                [download]);

            Assert.Null(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment("download.orphan.removed", 1), Times.Once);
            _metricsMock.Verify(m => m.Increment("download.orphan.unlinked_removed", It.IsAny<double>()), Times.Never);
        }

        [Fact]
        public async Task RemoveOrphansAsync_PersistedClientIdentifierIsExcludedFromLogs()
        {
            const string marker = "synthetic-orphan-private-passkey";
            var externalId = "https://tracker.example/announce?passkey=" + marker;
            var client = CreateClient();
            var download = await AddDownloadAsync("credential-orphan", client.Id, DownloadStatus.Downloading, DateTime.UtcNow.AddMinutes(-10));
            await _downloadRepository.FillMissingClientIdentifiersAsync(download.Id, externalId, isTorrentClient: true);
            var tracked = Assert.Single(await _downloadRepository.GetActiveAsync());
            Assert.Equal(externalId, tracked.GetExternalId());
            var logs = new CredentialLogRecorder<DownloadOrphanCleanupService>();
            var service = new DownloadOrphanCleanupService(_downloadRepository, _metricsMock.Object, logs);

            await service.RemoveOrphansAsync(client, CreateLiveSnapshot(client, []), [], [tracked]);

            Assert.Null(await _downloadRepository.GetByIdAsync(tracked.Id));
            Assert.Contains(logs.Lines, line => line.Contains("Removing orphaned download", StringComparison.Ordinal));
            logs.AssertNoCredentials(marker);
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_DoesNotRemoveRecentDownloadWhenLiveSnapshotIsEmpty()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "recent-empty-snapshot-download",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-1),
                metadata: new Dictionary<string, object>
                {
                    ["ClientDownloadId"] = "deleted-in-client"
                });
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, []),
                [],
                [download]);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        [Theory]
        [Trait("Method", "RemoveOrphansAsync")]
        [InlineData(true, false)]
        [InlineData(false, true)]
        public async Task RemoveOrphansAsync_DoesNotRemoveWhenEmptySnapshotIsNotTrusted(bool usedCachedSnapshot, bool isUnavailable)
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "untrusted-empty-snapshot-download",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10),
                metadata: new Dictionary<string, object>
                {
                    ["ClientDownloadId"] = "deleted-in-client"
                });
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                new ClientQueueFetchResult(
                    client,
                    [],
                    usedCachedSnapshot,
                    isUnavailable,
                    snapshotAge: null,
                    failureReason: isUnavailable ? "unavailable" : null,
                    snapshotState: isUnavailable ? "unavailable" : "cached",
                    snapshotRefreshedAtUtc: DateTimeOffset.UtcNow),
                [],
                [download]);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        [Theory]
        [Trait("Method", "RemoveOrphansAsync")]
        [InlineData(DownloadStatus.Completed)]
        [InlineData(DownloadStatus.Processing)]
        [InlineData(DownloadStatus.ImportPending)]
        [InlineData(DownloadStatus.Moved)]
        [InlineData(DownloadStatus.Failed)]
        public async Task RemoveOrphansAsync_DoesNotRemoveProtectedStatusesWithoutExternalId(DownloadStatus status)
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: $"protected-{status}",
                clientId: client.Id,
                status: status,
                startedAt: DateTime.UtcNow.AddMinutes(-10));
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, [new QueueItem { Id = "other-live-item" }]),
                [new QueueItem { Id = "other-live-item" }],
                [download]);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_RemovesKnownExternalIdMissingFromLiveSnapshot()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "known-orphan",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10),
                metadata: new Dictionary<string, object>
                {
                    ["ClientDownloadId"] = "missing-client-id"
                });
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                CreateLiveSnapshot(client, [new QueueItem { Id = "other-live-item" }]),
                [new QueueItem { Id = "other-live-item" }],
                [download]);

            Assert.Null(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment("download.orphan.removed", 1), Times.Once);
            _metricsMock.Verify(m => m.Increment("download.orphan.unlinked_removed", It.IsAny<double>()), Times.Never);
        }

        [Theory]
        [Trait("Method", "RemoveOrphansAsync")]
        [InlineData(true, false)]
        [InlineData(false, true)]
        public async Task RemoveOrphansAsync_DoesNotRemoveWhenSnapshotIsNotTrusted(bool usedCachedSnapshot, bool isUnavailable)
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "untrusted-snapshot-download",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10));
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                new ClientQueueFetchResult(
                    client,
                    [new QueueItem { Id = "other-live-item" }],
                    usedCachedSnapshot,
                    isUnavailable,
                    snapshotAge: null,
                    failureReason: isUnavailable ? "unavailable" : null,
                    snapshotState: isUnavailable ? "unavailable" : "cached",
                    snapshotRefreshedAtUtc: DateTimeOffset.UtcNow),
                [new QueueItem { Id = "other-live-item" }],
                [download]);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        [Fact]
        [Trait("Method", "RemoveOrphansAsync")]
        public async Task RemoveOrphansAsync_DoesNotRemoveWhenLiveSnapshotIsIncomplete()
        {
            var client = CreateClient();
            var download = await AddDownloadAsync(
                id: "incomplete-snapshot-download",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10));
            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();

            await service.RemoveOrphansAsync(
                client,
                new ClientQueueFetchResult(
                    client,
                    [new QueueItem { Id = "other-live-item" }],
                    usedCachedSnapshot: false,
                    isUnavailable: false,
                    snapshotAge: TimeSpan.Zero,
                    failureReason: null,
                    snapshotState: "live",
                    snapshotRefreshedAtUtc: DateTimeOffset.UtcNow,
                    isIncomplete: true),
                [new QueueItem { Id = "other-live-item" }],
                [download]);

            Assert.NotNull(await _downloadRepository.GetByIdAsync(download.Id));
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        [Theory]
        [Trait("Method", "RemoveOrphansAsync")]
        [InlineData(true)]
        [InlineData(false)]
        public async Task RemoveOrphansAsync_PreservesChangedPersistedState(bool importStarted)
        {
            var client = CreateClient();
            var original = await AddDownloadAsync(
                id: "changed-during-poll",
                clientId: client.Id,
                status: DownloadStatus.Downloading,
                startedAt: DateTime.UtcNow.AddMinutes(-10),
                metadata: importStarted ? new() { ["ClientDownloadId"] = "missing-client-item" } : null);
            var stale = Assert.Single(await _downloadRepository.GetActiveAsync());
            if (importStarted)
            {
                await _downloadRepository.UpdateAsync(original.Importing());
            }
            else
            {
                await _downloadRepository.FillMissingClientIdentifiersAsync(original.Id, "recovered-client-item", isTorrentClient: false);
            }

            var service = _provider.GetRequiredService<DownloadOrphanCleanupService>();
            await service.RemoveOrphansAsync(client, CreateLiveSnapshot(client, []), [], [stale]);

            var persisted = await _downloadRepository.GetByIdAsync(original.Id);
            Assert.Equal(importStarted ? DownloadStatus.ImportPending : DownloadStatus.Downloading, persisted?.Status);
            Assert.Equal(importStarted ? "missing-client-item" : "recovered-client-item", persisted?.GetExternalId());
            _metricsMock.Verify(m => m.Increment(It.IsAny<string>(), It.IsAny<double>()), Times.Never);
        }

        private async Task<Download> AddDownloadAsync(
            string id,
            string clientId,
            DownloadStatus status,
            DateTime startedAt,
            Dictionary<string, object>? metadata = null)
        {
            var download = new DownloadBuilder()
                .WithId(id)
                .WithStatus(status)
                .WithStartDate(startedAt)
                .WithTitle(id)
                .Build();

            download.DownloadClientId = clientId;
            download.Metadata = metadata ?? new Dictionary<string, object>();

            return await _downloadRepository.AddAsync(download);
        }

        private static DownloadClientConfiguration CreateClient() => new()
        {
            Id = "client-1",
            Name = "Mock Client",
            Type = "mock",
            IsEnabled = true
        };

        private static ClientQueueFetchResult CreateLiveSnapshot(
            DownloadClientConfiguration client,
            List<QueueItem> queueItems) => new(
                client,
                queueItems,
                usedCachedSnapshot: false,
                isUnavailable: false,
                snapshotAge: TimeSpan.Zero,
                failureReason: null,
                snapshotState: "live",
                snapshotRefreshedAtUtc: DateTimeOffset.UtcNow);
    }
}
