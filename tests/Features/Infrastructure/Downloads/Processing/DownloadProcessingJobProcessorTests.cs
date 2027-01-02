using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;

namespace Listenarr.Tests.Features.Infrastructure.Downloads.Processing
{
    [Trait("Name", "DownloadProcessingJobProcessorTests")]
    [Trait("Category", "DownloadProcessingJob")]
    public class DownloadProcessingJobProcessorTests : BaseTests
    {
        private readonly Mock<IDownloadImportService> downloadImportServiceMock = new();
        private readonly DownloadClientGatewayMock downloadClientGatewayMock = new();

        public override async Task InitializeAsync()
        {
            _services.AddSingleton<IDownloadClientGateway>(downloadClientGatewayMock);
            Init();
            await AddAuthorizedRootAsync(FileService.GetTempPath());
        }

        [Fact]
        public async Task ClientRetention_SurvivesStalePollSnapshotAndMetadataUpdates()
        {
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook()).Build());
            var stale = (await _downloadRepository.GetByIdAsync(download.Id))!;
            download.SetMetadata(Download.ImportSourceRetentionRequiredMetadataKey, true);
            await _downloadRepository.UpdateAsync(download);
            stale.Progress = 100;
            await _downloadRepository.UpdateAsync(stale);
            await _downloadRepository.UpdateMetadataAsync(download.Id,
                Download.ImportSourceRetentionRequiredMetadataKey, false);
            Assert.Equal(bool.TrueString, (await _downloadRepository.GetByIdAsync(download.Id))!
                .GetMetadataString(Download.ImportSourceRetentionRequiredMetadataKey));
        }

        [Theory]
        [InlineData(false, false)]
        [InlineData(null, false)]
        [InlineData(true, true)]
        [InlineData(true, false)]
        public async Task Import_PersistsClientRetentionBeforePublication(bool? clientPermission, bool alreadyRetained)
        {
            var importService = new Mock<IDownloadImportService>(MockBehavior.Strict);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));
            var expectedRetention = clientPermission != true || alreadyRetained;
            var sourceDirectory = FileService.GetTempDirectory("client-retention-processing");
            var source = await FileService.GetFileAsync(sourceDirectory, "book.mp3", "audio");
            downloadClientGatewayMock.SourceFiles = [source];
            downloadClientGatewayMock.CanMoveFiles = clientPermission;
            var audiobook = await CreateAudiobook();
            var download = new DownloadBuilder().WithAudiobook(audiobook)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(sourceDirectory).WithCompletedStatus(DateTime.UtcNow).Build();
            if (alreadyRetained) download.SetMetadata(Download.ImportSourceRetentionRequiredMetadataKey, true);
            download = await _downloadRepository.AddAsync(download);
            importService.Setup(service => service.ImportDownloadFilesAsync(It.IsAny<Audiobook>(),
                It.IsAny<List<string>>(), It.IsAny<CancellationToken>(), It.IsAny<DownloadImportOptions?>()))
                .Returns(async (Audiobook _, List<string> files, CancellationToken _, DownloadImportOptions? options) =>
                {
                    Assert.Equal(expectedRetention, options!.ForceCopyAndRetainSource);
                    var saved = (await _downloadRepository.GetByIdAsync(download.Id))!;
                    Assert.Equal(expectedRetention, bool.TryParse(saved.GetMetadataString(
                        Download.ImportSourceRetentionRequiredMetadataKey), out var retained) && retained);
                    return new List<ImportResult> { ImportResult.ImportSuccess(FileAction.Move,
                        expectedRetention ? FileAction.Copy : FileAction.Move,
                        expectedRetention ? ImportSourceDisposition.Retained : ImportSourceDisposition.Retired,
                        files[0], files[0], wasRegisteredToAudiobook: true) };
                });
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder().WithDownload(download).Build());
            await _provider.GetRequiredService<DownloadProcessingJobProcessor>().ProcessQueueAsync(CancellationToken.None);
            var savedJob = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.True(savedJob.Status == ProcessingJobStatus.Completed, $"{savedJob.ErrorMessage}; {string.Join(" | ", savedJob.ProcessingLog)}");
            Assert.Equal(expectedRetention.ToString(), (await _downloadRepository.GetByIdAsync(download.Id))!
                .GetMetadataString(Download.SourceRetainedMetadataKey));
            importService.VerifyAll();
        }


        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task PostImportRetry_DoesNotPersistNestedTransportCredentials(bool finalization)
        {
            const string marker = "synthetic-processing-retry-capability";
            var remote = new HttpRequestException("Failure at https://fixture.invalid/" + marker, null,
                System.Net.HttpStatusCode.ServiceUnavailable);
            var scan = new Mock<IScanQueueService>();
            var finalize = new Mock<IImportFinalizationService>();
            scan.Setup(service => service.EnqueueScanAsync(It.IsAny<Audiobook>(), It.IsAny<string?>(), It.IsAny<string?>()))
                .ThrowsAsync(remote);
            finalize.Setup(service => service.FinalizeAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<int>(),
                    It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool?>(),
                    It.IsAny<Dictionary<string, object>?>(), It.IsAny<CancellationToken>()))
                .ThrowsAsync(new InvalidOperationException(marker, remote));
            Init(builder => builder.WithSingleton<IScanQueueService>(scan.Object)
                .WithSingleton<IImportFinalizationService>(finalize.Object));

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(FileService.GetTempDirectory("credential-retry"))
                .WithCompletedStatus(DateTime.UtcNow).Build());
            var job = new DownloadProcessingJobBuilder().WithDownload(download).Build();
            job.SetCheckpoint("FilesImported", 1);
            job.SetCheckpoint("ClientMarkedImported");
            if (finalization) job.SetCheckpoint("ScanEnqueued", Guid.NewGuid().ToString());
            job = await _downloadProcessingJobRepository.AddAsync(job);

            await _provider.GetRequiredService<DownloadProcessingJobProcessor>().ProcessQueueAsync(CancellationToken.None);

            var saved = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.Equal(ProcessingJobStatus.Pending, saved.Status);
            Assert.Equal(1, saved.RetryCount);
            Assert.True(saved.HasCheckpoint("FilesImported"));
            Assert.True(saved.HasCheckpoint("ClientMarkedImported"));
            Assert.Equal(finalization, saved.HasCheckpoint("ScanEnqueued"));
            var history = await _historyRepository.GetByCorrelationIdAsync(saved.GetOrCreateCorrelationId());
            var retry = Assert.Single(history, item => item.EventType == HistoryEvents.ImportRetry);
            Assert.DoesNotContain(marker, saved.ErrorMessage!, StringComparison.Ordinal);
            Assert.DoesNotContain(marker, string.Join(" ", saved.ProcessingLog), StringComparison.Ordinal);
            Assert.DoesNotContain(marker, retry.Message!, StringComparison.Ordinal);
            Assert.Contains("HTTP 503", saved.ErrorMessage!, StringComparison.Ordinal);
            Assert.Equal(saved.ErrorMessage, retry.Message);
        }

        [Fact]
        public async Task CompletedDownload_With_NoPathFails()
        {
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath("")
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            var downloadProcessingJobProcessor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await downloadProcessingJobProcessor.ProcessQueueAsync(CancellationToken.None);

            downloadImportServiceMock.Verify(m => m.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()),
                Times.Never);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Failed, job.Status);
        }

        [Theory]
        [InlineData("directoryMissing", false)]
        [InlineData("directoryExists", true)]
        public async Task CompletedDownload_With_MissingSource(string path, bool pathExists)
        {
            var sourceDirectory = FileService.GetTempDirectory("source-directory");
            path = Path.Join(sourceDirectory, path);
            if (pathExists)
            {
                Directory.CreateDirectory(path);
            }

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(path)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // First try
            var downloadProcessingJobProcessor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await downloadProcessingJobProcessor.ProcessQueueAsync(CancellationToken.None);

            downloadImportServiceMock.Verify(m => m.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()),
                Times.Never);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(1, job.RetryCount);
            Assert.NotEmpty(job.ErrorMessage);

            download = await _downloadRepository.FindAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.ImportPending, download.Status);

            job.RetryCount = job.MaxRetries;
            await TestUtils.CancelJobRetryWait(_downloadProcessingJobRepository, job);

            // Last try
            await downloadProcessingJobProcessor.ProcessQueueAsync(CancellationToken.None);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Failed, job.Status);

            download = await _downloadRepository.FindAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.ImportBlocked, download.Status);
            Assert.NotNull(download.ImportBlockMessages);
            Assert.Contains(download.ImportBlockMessages, m => m.Contains($"job {job.Id}", StringComparison.OrdinalIgnoreCase));
            Assert.DoesNotContain(download.ImportBlockMessages, m => m.Contains("{job.Id}", StringComparison.OrdinalIgnoreCase));
        }

        [Theory]
        [InlineData(0, ProcessingJobStatus.Failed)]
        [InlineData(3, ProcessingJobStatus.Pending)]
        [Trait("Scenario", "The configured retry budget decides whether a first failure is terminal")]
        public async Task MissingSource_RespectsTheConfiguredRetryBudget(int maxRetries, ProcessingJobStatus expected)
        {
            // Settings > Download exposes this as Missing-source Max Retries. With a budget of zero
            // the first failure is terminal; with the default of three it schedules a retry. The
            // second case is the control: without it this would also pass against an implementation
            // that always failed immediately.
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMissingSourceMaxRetries(maxRetries)
                .Build());

            var sourceDirectory = FileService.GetTempDirectory("budget-source");
            var missing = Path.Join(sourceDirectory, "notThere");

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(missing)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(maxRetries, job!.MaxRetries);
            Assert.Equal(expected, job.Status);
        }

        [Fact]
        [Trait("Scenario", "The configured initial delay decides when the first retry falls due")]
        public async Task MissingSource_RespectsTheConfiguredRetryInitialDelay()
        {
            // Settings > Download exposes this as Missing-source Retry Initial Delay. Nothing
            // else asserts that the processor reads it. The domain tests hand ScheduleRetry a
            // delay directly, so a processor that ignored the setting and let the parameter
            // default to thirty seconds would keep every one of them green. Ten minutes is far
            // enough from that default that the two cannot be mistaken for each other.
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMissingSourceRetryInitialDelaySeconds(600)
                .Build());

            var sourceDirectory = FileService.GetTempDirectory("delay-source");
            var missing = Path.Join(sourceDirectory, "notThere");

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(missing)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            var before = DateTime.UtcNow;
            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job!.Status);
            Assert.NotNull(job.NextRetryAt);
            Assert.InRange((job.NextRetryAt!.Value - before).TotalSeconds, 570, 660);
        }

        [Fact]
        [Trait("Scenario", "ExternalImportResolverRecoversStaleDownloadPath")]
        public async Task Import_ExternalClientStaleDownloadPath_UsesResolvedSourceFiles()
        {
            // Arrange
            var source = FileService.GetTempDirectory("source");
            var filePath = await FileService.GetFileAsync(source, "audiobook.mp3");
            var stalePath = Path.Join(FileService.GetTempDirectory("stale-source"), "missing-client-path");

            downloadClientGatewayMock.SourceFiles = [filePath];

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithCompletedStatus(at: DateTime.UtcNow)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithAudiobook(await CreateAudiobook())
                .WithPath(stalePath)
                .Build());

            await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert
            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Moved, download.Status);
            Assert.Equal(1, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.GetQueueItemAsync)));
        }

        [Fact]
        [Trait("Scenario", "DirectDownloadMissingStagedFileRetries")]
        public async Task Import_DirectDownloadMissingStagedFile_RetriesWithoutExternalClientRecovery()
        {
            // Arrange
            var missingPath = Path.Join(FileService.GetTempDirectory("ddl-source"), "missing.m4b");
            var audiobook = await CreateAudiobook();
            var download = await _downloadRepository.AddAsync(new Download
            {
                Id = $"ddl-{Guid.NewGuid():N}",
                AudiobookId = audiobook.Id,
                Title = "DDL Book",
                Artist = "DDL Author",
                Album = "DDL Book",
                DownloadClientId = DirectDownloadMetadataKeys.ClientId,
                Status = DownloadStatus.Completed,
                StartedAt = DateTime.UtcNow.AddMinutes(-5),
                CompletedAt = DateTime.UtcNow,
                DownloadPath = missingPath,
                Metadata = new Dictionary<string, object>
                {
                    [DirectDownloadMetadataKeys.DownloadType] = DirectDownloadMetadataKeys.ClientId
                }
            });

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert
            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(1, job.RetryCount);
            Assert.Contains("Direct-download source path not found", job.ErrorMessage, StringComparison.OrdinalIgnoreCase);
            Assert.Equal(0, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.GetQueueItemAsync)));
        }

        [Fact]
        public async Task Import_DirectDownloadArchivePlan_ForcesArchiveExtraction()
        {
            // Given
            var importService = new Mock<IDownloadImportService>();
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()))
                .ReturnsAsync((Audiobook _, List<string> files, CancellationToken _, DownloadImportOptions? _) =>
                    [ImportResult.ImportSuccess(FileAction.Copy, files[0], files[0], wasRegisteredToAudiobook: true)]);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));
            var sourceDirectory = FileService.GetTempDirectory("ddl-archive-source");
            var archivePath = await FileService.GetFileAsync(sourceDirectory, "book.zip");
            var audiobook = await CreateAudiobook();
            var download = await _downloadRepository.AddAsync(new Download
            {
                Id = $"ddl-{Guid.NewGuid():N}",
                AudiobookId = audiobook.Id,
                Title = "DDL Archive Book",
                Artist = "DDL Author",
                Album = "DDL Archive Book",
                DownloadClientId = DirectDownloadMetadataKeys.ClientId,
                Status = DownloadStatus.Completed,
                StartedAt = DateTime.UtcNow.AddMinutes(-5),
                CompletedAt = DateTime.UtcNow,
                DownloadPath = archivePath,
                Metadata = new Dictionary<string, object>
                {
                    [DirectDownloadMetadataKeys.DownloadType] = DirectDownloadMetadataKeys.ClientId,
                    [DirectDownloadMetadataKeys.RequiresArchiveExtraction] = true
                }
            });
            var job = await _downloadProcessingJobRepository.AddAsync(
                new DownloadProcessingJobBuilder()
                    .WithDownload(download)
                    .Build());

            // When
            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            // Then
            importService.Verify(service => service.ImportDownloadFilesAsync(
                It.Is<Audiobook>(item => item.Id == audiobook.Id),
                It.Is<List<string>>(files => files.Contains(archivePath)),
                It.IsAny<CancellationToken>(),
                It.Is<DownloadImportOptions>(options =>
                    options.ForceArchiveExtraction
                    && options.CompatibilityBatchId == Guid.Parse(job.Id))), Times.Once);
        }

        [Fact]
        public async Task Import_DeferredCompatibilityCleanup_PersistsSourceRetainedFalseAndStableBatchId()
        {
            var importService = new Mock<IDownloadImportService>(MockBehavior.Strict);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));
            var sourceDirectory = FileService.GetTempDirectory(
                "deferred-cleanup-processing-source");
            var sourcePath = await FileService.GetFileAsync(
                sourceDirectory,
                "book.m4b",
                "audio");
            downloadClientGatewayMock.SourceFiles = [sourcePath];
            var audiobook = await CreateAudiobook();
            var finalPath = Path.Join(audiobook.BasePath, "book.m4b");
            await File.WriteAllTextAsync(finalPath, "audio");
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.Is<Audiobook>(candidate => candidate.Id == audiobook.Id),
                    It.Is<List<string>>(files => files.SequenceEqual(new[] { sourcePath })),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions>()))
                .ReturnsAsync((
                    Audiobook _,
                    List<string> _,
                    CancellationToken _,
                    DownloadImportOptions _) =>
                    [ImportResult.ImportSuccess(
                        FileAction.Move,
                        FileAction.Copy,
                        ImportSourceDisposition.Retired,
                        sourcePath,
                        finalPath,
                        wasRegisteredToAudiobook: true,
                        warningCode: "source_cleanup_deferred_to_download_client",
                        message: "Destination verified; source cleanup is deferred to the download client.")]);
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithCompletedStatus(at: DateTime.UtcNow)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithAudiobook(audiobook)
                .WithPath(sourceDirectory)
                .Build());
            var job = await _downloadProcessingJobRepository.AddAsync(
                new DownloadProcessingJobBuilder()
                    .WithDownload(download)
                    .Build());

            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.True(
                job.Status == ProcessingJobStatus.Completed,
                $"Expected Completed, got {job.Status}: {job.ErrorMessage}; log: {string.Join(" | ", job.ProcessingLog)}");
            Assert.True(job.TryGetJobDataString(
                Download.SourceRetainedMetadataKey,
                out var sourceRetained));
            Assert.Equal(bool.FalseString, sourceRetained);
            var persistedDownload = (await _downloadRepository.GetByIdAsync(download.Id))!;
            Assert.Equal(DownloadStatus.Moved, persistedDownload.Status);
            Assert.Equal(
                bool.FalseString,
                persistedDownload.GetMetadataString(
                    Download.SourceRetainedMetadataKey));
            importService.Verify(service => service.ImportDownloadFilesAsync(
                It.IsAny<Audiobook>(),
                It.IsAny<List<string>>(),
                It.IsAny<CancellationToken>(),
                It.Is<DownloadImportOptions>(options =>
                    options.CompatibilityBatchId == Guid.Parse(job.Id))),
                Times.Once);
        }

        [Fact]
        public async Task Import_AllCandidatesSkipped_PersistsSourceRetainedTrue()
        {
            var importService = new Mock<IDownloadImportService>(MockBehavior.Strict);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));
            var sourceDirectory = FileService.GetTempDirectory(
                "all-skipped-processing-source");
            var sourcePath = await FileService.GetFileAsync(
                sourceDirectory,
                "candidate.m4b",
                "candidate");
            downloadClientGatewayMock.SourceFiles = [sourcePath];
            var audiobook = await CreateAudiobook();
            var existingPath = await FileService.GetFileAsync(
                audiobook.BasePath,
                "existing.m4b",
                "existing");
            await _audiobookFileRepository.AddAsync(new AudiobookFileBuilder()
                .WithAudiobook(audiobook)
                .WithPath(existingPath)
                .WithFormat("m4b")
                .Build());
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.Is<Audiobook>(candidate => candidate.Id == audiobook.Id),
                    It.Is<List<string>>(files => files.SequenceEqual(new[] { sourcePath })),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions>()))
                .ReturnsAsync([
                    ImportResult.Skipped(
                        "candidate quality is not better than existing",
                        sourcePath)
                ]);
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithCompletedStatus(at: DateTime.UtcNow)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithAudiobook(audiobook)
                .WithPath(sourceDirectory)
                .Build());
            var job = await _downloadProcessingJobRepository.AddAsync(
                new DownloadProcessingJobBuilder()
                    .WithDownload(download)
                    .Build());

            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.Equal(ProcessingJobStatus.Completed, job.Status);
            Assert.True(job.TryGetJobDataString(
                Download.SourceRetainedMetadataKey,
                out var sourceRetained));
            Assert.Equal(bool.TrueString, sourceRetained);
            var persistedDownload = (await _downloadRepository.GetByIdAsync(download.Id))!;
            Assert.Equal(
                bool.TrueString,
                persistedDownload.GetMetadataString(
                    Download.SourceRetainedMetadataKey));
            Assert.True(File.Exists(sourcePath));
        }

        [Fact]
        public async Task Import_FailedPublication_PersistsFailureContractInHistory()
        {
            var importService = new Mock<IDownloadImportService>();
            var sourceDirectory = FileService.GetTempDirectory("failed-publication-source");
            var sourcePath = await FileService.GetFileAsync(sourceDirectory, "book.m4b");
            var finalPath = Path.Join(FileService.GetTempDirectory("failed-publication-destination"), "book.m4b");
            const string warningCode = "weak-storage-copy-retained";
            const string message = "Move was reduced to copy and the source was retained";
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()))
                .ReturnsAsync([
                    new ImportResult
                    {
                        Success = false,
                        Action = FileAction.Copy,
                        RequestedAction = FileAction.Move,
                        EffectiveAction = FileAction.Copy,
                        SourceDisposition = ImportSourceDisposition.Retained,
                        WarningCode = warningCode,
                        SourcePath = sourcePath,
                        FinalPath = finalPath,
                        Message = message
                    }
                ]);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));
            var audiobook = await CreateAudiobook();
            var download = await _downloadRepository.AddAsync(new Download
            {
                Id = $"ddl-{Guid.NewGuid():N}",
                AudiobookId = audiobook.Id,
                Title = "Failed Publication Book",
                Artist = "DDL Author",
                Album = "Failed Publication Book",
                DownloadClientId = DirectDownloadMetadataKeys.ClientId,
                Status = DownloadStatus.Completed,
                StartedAt = DateTime.UtcNow.AddMinutes(-5),
                CompletedAt = DateTime.UtcNow,
                DownloadPath = sourcePath,
                Metadata = new Dictionary<string, object>
                {
                    [DirectDownloadMetadataKeys.DownloadType] = DirectDownloadMetadataKeys.ClientId
                }
            });
            // Start with the retry budget spent, so this exercises the attempt that gives up.
            // A failed publication is retried now rather than blocking on the first attempt, and
            // the FailedResults contract below is written by the terminal attempt, which is the
            // one this test is about.
            var seed = new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build();
            seed.RetryCount = seed.MaxRetries;
            var job = await _downloadProcessingJobRepository.AddAsync(seed);

            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.Equal(ProcessingJobStatus.Failed, job.Status);
            var page = await _historyRepository.QueryAsync(new HistoryQuery
            {
                DownloadId = download.Id.ToUpperInvariant(),
                Limit = 100
            });
            var failedImport = Assert.Single(page.Records, history =>
                history.EventType == HistoryEvents.ImportFailed);
            using var details = JsonDocument.Parse(failedImport.Data!);
            var failedResult = Assert.Single(details.RootElement
                .GetProperty("FailedResults")
                .EnumerateArray());
            Assert.Equal((int)FileAction.Copy, failedResult.GetProperty("Action").GetInt32());
            Assert.Equal((int)FileAction.Move, failedResult.GetProperty("RequestedAction").GetInt32());
            Assert.Equal((int)FileAction.Copy, failedResult.GetProperty("EffectiveAction").GetInt32());
            Assert.Equal((int)ImportSourceDisposition.Retained,
                failedResult.GetProperty("SourceDisposition").GetInt32());
            Assert.Equal(warningCode, failedResult.GetProperty("WarningCode").GetString());
            Assert.Equal(sourcePath, failedResult.GetProperty("SourcePath").GetString());
            Assert.Equal(finalPath, failedResult.GetProperty("FinalPath").GetString());
            Assert.Equal(message, failedResult.GetProperty("Message").GetString());
        }

        [Fact]
        public async Task Import_SingleFile_UpdatesStatus()
        {
            // Arrange
            var source = FileService.GetTempDirectory("source");
            var filePath = await FileService.GetFileAsync(source, "audiobook.mp3");

            downloadClientGatewayMock.SourceFiles = [filePath];

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithCompletedStatus(at: DateTime.UtcNow)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithAudiobook(await CreateAudiobook())
                .WithPath(source)
                .Build());

            await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert
            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.True(download.Status == DownloadStatus.Moved, $"Expected Moved, got {download.Status}");
        }

        [Fact]
        [Trait("Scenario", "ImportSuccessEnqueuesLibraryScan")]
        public async Task Import_Success_EnqueuesScanForAudiobookLibraryPath()
        {
            // Arrange
            var source = FileService.GetTempDirectory("source");
            var filePath = await FileService.GetFileAsync(source, "audiobook.mp3");

            downloadClientGatewayMock.SourceFiles = [filePath];

            var audiobook = await CreateAudiobook();
            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithCompletedStatus(at: DateTime.UtcNow)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithAudiobook(audiobook)
                .WithPath(source)
                .Build());

            await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert
            var scanQueue = Assert.IsType<ScanQueueService>(_provider.GetRequiredService<IScanQueueService>());
            Assert.True(scanQueue.Reader.TryRead(out var scanJob));
            Assert.Equal(audiobook.Id, scanJob.AudiobookId);
            Assert.Null(scanJob.Path);
        }

        [Fact]
        [Trait("Scenario", "StaleMovedImportJobIsIdempotent")]
        public async Task ProcessQueue_AlreadyMovedDownload_CompletesJobWithoutImportOrScan()
        {
            // Arrange
            var source = FileService.GetTempDirectory("source");
            await FileService.GetFileAsync(source, "audiobook.mp3");

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithStatus(DownloadStatus.Moved)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithAudiobook(await CreateAudiobook())
                .WithPath(source)
                .Build());

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert
            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Completed, job.Status);
            Assert.Contains(job.ProcessingLog, m => m.Contains("already imported", StringComparison.OrdinalIgnoreCase));

            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.Moved, download.Status);

            downloadImportServiceMock.Verify(m => m.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()),
                Times.Never);

            Assert.Equal(0, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.GetQueueItemAsync)));
            var scanQueue = Assert.IsType<ScanQueueService>(_provider.GetRequiredService<IScanQueueService>());
            Assert.False(scanQueue.Reader.TryRead(out _));
        }

        [Fact]
        public async Task Import_MultipleFiles_UpdatesStatus()
        {
            // Arrange
            var source = FileService.GetTempDirectory("source");
            var filePath1 = await FileService.GetFileAsync(source, "audiobook1.mp3");
            var filePath2 = await FileService.GetFileAsync(source, "audiobook2.mp3");
            var filePath3 = await FileService.GetFileAsync(source, "audiobook3.mp3");

            downloadClientGatewayMock.SourceFiles = [
                filePath1,
                filePath2,
                filePath3
            ];

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithCompletedStatus(at: DateTime.UtcNow)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithAudiobook(await CreateAudiobook())
                .WithPath(source)
                .Build());

            await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert
            download = await _downloadRepository.GetByIdAsync(download.Id);
            Assert.NotNull(download);
            Assert.True(download.Status == DownloadStatus.Moved, $"Expected Moved, got {download.Status}");
        }

        [Fact]
        public async Task Import_OnlyRelevantFiles()
        {
            var basePath = FileService.GetTempDirectory("destination");
            var sourcePath = FileService.GetTempDirectory("downloads");
            var targetAudioPath = await FileService.GetFileAsync(sourcePath, "Target Book.m4b");
            var coverPath = await FileService.GetFileAsync(sourcePath, "cover.jpg");
            await FileService.GetFileAsync(sourcePath, "Different Book.m4b");

            downloadClientGatewayMock.SourceFiles = [
                targetAudioPath,
                coverPath
            ];

            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(basePath)
                .Build());

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(audiobook)
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithCompletedStatus(at: DateTime.UtcNow)
                .WithPath(sourcePath)
                .Build());

            await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            Assert.True(File.Exists(Path.Join(basePath, "Target Book.m4b")));
            Assert.True(File.Exists(Path.Join(basePath, "cover.jpg")));
            Assert.False(File.Exists(Path.Join(basePath, "Different Book.m4b")));
        }

        [Fact]
        public async Task RetryJob_IsNotProcessedBeforeTheRetryTimerExpires()
        {
            var sourceDirectory = FileService.GetTempDirectory("source-directory");
            var path = Path.Join(sourceDirectory, "missing");

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(path)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // First try: Should trigger a retry
            var downloadProcessingJobProcessor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await downloadProcessingJobProcessor.ProcessQueueAsync(CancellationToken.None);

            downloadImportServiceMock.Verify(m => m.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()),
                Times.Never);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(1, job.RetryCount);
            Assert.NotEmpty(job.ErrorMessage);

            download = await _downloadRepository.FindAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.ImportPending, download.Status);

            // Retry immediately
            await downloadProcessingJobProcessor.ProcessQueueAsync(CancellationToken.None);

            // Job is not modified
            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(1, job.RetryCount);

            // Retry after timer expires
            await TestUtils.CancelJobRetryWait(_downloadProcessingJobRepository, job);
            await downloadProcessingJobProcessor.ProcessQueueAsync(CancellationToken.None);

            // Job is retried (and refailed)
            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(2, job.RetryCount);
        }

        [Fact]
        public async Task ProcessJob_MarkItemImported()
        {
            var sourceDirectory = FileService.GetTempDirectory("source-directory");
            var file1 = await FileService.GetFileAsync(sourceDirectory, "Target Book.m4b");

            downloadClientGatewayMock.SourceFiles = [file1];

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(sourceDirectory)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());

            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            Assert.Equal(0, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.MarkItemAsImportedAsync)));

            // Process the job
            var downloadProcessingJobProcessor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await downloadProcessingJobProcessor.ProcessQueueAsync(CancellationToken.None);

            // Job is retried (and refailed)
            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Completed, job.Status);

            Assert.Equal(1, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.MarkItemAsImportedAsync)));
        }

        [Fact]
        public async Task FinalizationRetry_DoesNotRepeatCompletedFileImport()
        {
            var sourceDirectory = FileService.GetTempDirectory("checkpoint-source");
            var file = await FileService.GetFileAsync(sourceDirectory, "Checkpoint Book.m4b");
            downloadClientGatewayMock.SourceFiles = [file];
            downloadClientGatewayMock.MarkImportedResult = false;

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(sourceDirectory)
                .WithCompletedStatus(DateTime.UtcNow)
                .Build());
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            job = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.True(job.HasCheckpoint("FilesImported"));
            Assert.False(job.HasCheckpoint("ClientMarkedImported"));
            Assert.Equal(DownloadStatus.ImportPending, (await _downloadRepository.GetByIdAsync(download.Id))!.Status);
            Assert.Equal(1, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.GetQueueItemAsync)));

            downloadClientGatewayMock.MarkImportedResult = true;
            await TestUtils.CancelJobRetryWait(_downloadProcessingJobRepository, job);
            await processor.ProcessQueueAsync(CancellationToken.None);

            Assert.Equal(DownloadStatus.Moved, (await _downloadRepository.GetByIdAsync(download.Id))!.Status);
            Assert.Equal(1, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.GetQueueItemAsync)));
            Assert.Equal(2, downloadClientGatewayMock.GetCallCount(nameof(downloadClientGatewayMock.MarkItemAsImportedAsync)));
        }

        [Fact]
        [Trait("Scenario", "FailedFileImportRetriesBeforeBlocking")]
        public async Task Import_FileImportFailure_RetriesBeforeBlockingTheDownload()
        {
            // Arrange
            var source = FileService.GetTempDirectory("failing-source");
            var filePath = await FileService.GetFileAsync(source, "audiobook.mp3");
            downloadClientGatewayMock.SourceFiles = [filePath];

            var importService = new Mock<IDownloadImportService>();
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()))
                .ReturnsAsync((Audiobook _, List<string> files, CancellationToken _, DownloadImportOptions? _) =>
                    [ImportResult.ImportFailure(FileAction.Copy, files[0], files[0])]);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(source)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            // Act
            var processor = _provider.GetRequiredService<DownloadProcessingJobProcessor>();
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert: the first failure is retried, not treated as terminal
            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(1, job.RetryCount);

            download = await _downloadRepository.FindAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.ImportPending, download.Status);

            // Act: spend the remaining attempts
            job.RetryCount = job.MaxRetries;
            await TestUtils.CancelJobRetryWait(_downloadProcessingJobRepository, job);
            await processor.ProcessQueueAsync(CancellationToken.None);

            // Assert: an import that keeps failing still ends up blocked
            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Failed, job.Status);

            download = await _downloadRepository.FindAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.ImportBlocked, download.Status);
        }

        [Fact]
        [Trait("Scenario", "FailedAudioWithSkippedCompanionRetries")]
        public async Task Import_FailedAudioWithSkippedCompanion_RetriesBeforeBlockingTheDownload()
        {
            var source = FileService.GetTempDirectory("failing-audio-skipped-cover-source");
            var audioPath = await FileService.GetFileAsync(source, "audiobook.mp3");
            var coverPath = await FileService.GetFileAsync(source, "cover.jpg");
            downloadClientGatewayMock.SourceFiles = [audioPath, coverPath];

            var importService = new Mock<IDownloadImportService>();
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()))
                .ReturnsAsync([
                    ImportResult.ImportFailure(FileAction.Copy, audioPath, audioPath),
                    ImportResult.Skipped("No successful audio import in batch", coverPath)
                ]);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(source)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = (await _downloadProcessingJobRepository.GetByIdAsync(job.Id))!;
            Assert.Equal(ProcessingJobStatus.Pending, job.Status);
            Assert.Equal(1, job.RetryCount);
            Assert.Equal(DownloadStatus.ImportPending, (await _downloadRepository.FindAsync(download.Id))!.Status);
        }

        [Fact]
        [Trait("Scenario", "FailedFileImportRetryUsesTheConfiguredInitialDelay")]
        public async Task Import_FileImportFailure_RetryWaitsTheConfiguredInitialDelay()
        {
            // The file-import retry path is the one retry call that was added alongside the
            // configured delay rather than before it, so it is the one most easily left on the
            // parameter's default of thirty seconds. Ten minutes cannot be mistaken for that.
            var source = FileService.GetTempDirectory("failing-source-delay");
            var filePath = await FileService.GetFileAsync(source, "audiobook.mp3");
            downloadClientGatewayMock.SourceFiles = [filePath];

            var importService = new Mock<IDownloadImportService>();
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()))
                .ReturnsAsync((Audiobook _, List<string> files, CancellationToken _, DownloadImportOptions? _) =>
                    [ImportResult.ImportFailure(FileAction.Copy, files[0], files[0])]);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));

            // Saved after Init, which rebuilds the provider the processor reads settings through.
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithMissingSourceRetryInitialDelaySeconds(600)
                .Build());

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(source)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            var before = DateTime.UtcNow;
            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Pending, job!.Status);
            Assert.NotNull(job.NextRetryAt);
            Assert.InRange((job.NextRetryAt!.Value - before).TotalSeconds, 570, 660);
        }

        [Fact]
        [Trait("Scenario", "PartialImportFailureStaysTerminal")]
        public async Task Import_PartialFileImportFailure_BlocksOnTheFirstAttemptAndKeepsFailedResults()
        {
            // The other half of the change above, and the reason it is scoped to the all-failed
            // case. Retrying a partial failure buys nothing: the retry re-enters the import block
            // from the top, and under the Move completed-file action the file that did import is
            // no longer in the download directory, so the count guard fails the job on a mismatch
            // caused by the earlier success. The history entry would then carry that mismatch
            // instead of the per-file FailedResults asserted below.
            var source = FileService.GetTempDirectory("partial-failure-source");
            var importedPath = await FileService.GetFileAsync(source, "one.mp3");
            var failedPath = await FileService.GetFileAsync(source, "two.mp3");
            downloadClientGatewayMock.SourceFiles = [importedPath, failedPath];

            var importService = new Mock<IDownloadImportService>();
            importService
                .Setup(service => service.ImportDownloadFilesAsync(
                    It.IsAny<Audiobook>(),
                    It.IsAny<List<string>>(),
                    It.IsAny<CancellationToken>(),
                    It.IsAny<DownloadImportOptions?>()))
                .ReturnsAsync([
                    ImportResult.ImportSuccess(FileAction.Move, importedPath, importedPath, wasRegisteredToAudiobook: true),
                    ImportResult.ImportFailure(FileAction.Move, failedPath, failedPath)
                ]);
            Init(builder => builder.WithSingleton<IDownloadImportService>(importService.Object));

            var download = await _downloadRepository.AddAsync(new DownloadBuilder()
                .WithAudiobook(await CreateAudiobook())
                .WithDownloadClientConfiguration(await CreateDownloadClientConfiguration())
                .WithPath(source)
                .WithCompletedStatus(at: DateTime.UtcNow)
                .Build());
            var job = await _downloadProcessingJobRepository.AddAsync(new DownloadProcessingJobBuilder()
                .WithDownload(download)
                .Build());

            await _provider.GetRequiredService<DownloadProcessingJobProcessor>()
                .ProcessQueueAsync(CancellationToken.None);

            job = await _downloadProcessingJobRepository.GetByIdAsync(job.Id);
            Assert.NotNull(job);
            Assert.Equal(ProcessingJobStatus.Failed, job.Status);
            Assert.Equal(0, job.RetryCount);

            download = await _downloadRepository.FindAsync(download.Id);
            Assert.NotNull(download);
            Assert.Equal(DownloadStatus.ImportBlocked, download.Status);

            var page = await _historyRepository.QueryAsync(new HistoryQuery
            {
                DownloadId = download.Id.ToUpperInvariant(),
                Limit = 100
            });
            var failedImport = Assert.Single(page.Records, history =>
                history.EventType == HistoryEvents.ImportFailed);
            using var details = JsonDocument.Parse(failedImport.Data!);
            var failedResult = Assert.Single(details.RootElement
                .GetProperty("FailedResults")
                .EnumerateArray());
            Assert.Equal(failedPath, failedResult.GetProperty("SourcePath").GetString());
        }
    }
}
