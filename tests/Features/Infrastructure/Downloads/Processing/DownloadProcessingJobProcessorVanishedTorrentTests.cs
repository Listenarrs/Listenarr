using System.Net;
using System.Text;
using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Listenarr.Tests.Features.Infrastructure.Downloads.Processing
{
    /// <summary>
    /// A torrent the client no longer lists has no file list to ask for. When its payload is
    /// still in the download folder, the import has to publish it from there.
    /// </summary>
    [Trait("Name", "DownloadProcessingJobProcessorVanishedTorrentTests")]
    [Trait("Category", "DownloadProcessingJob")]
    public class DownloadProcessingJobProcessorVanishedTorrentTests : BaseTests
    {
        private const string TorrentHash = "0123456789abcdef0123456789abcdef01234567";

        private const string ListedBookFile = """[{"name":"BookFolder/book.m4b","priority":1}]""";

        [Theory]
        [InlineData(HttpStatusCode.NotFound, "")]
        [InlineData(HttpStatusCode.OK, "[]")]
        public async Task ProcessQueueAsync_QbittorrentItemRemovedAfterPoll_PublishesOnlyTheFilesItListed(
            HttpStatusCode filesStatus,
            string filesBody)
        {
            // The recorded subfolder also holds audio the torrent never listed.
            using var scenario = await ArrangeAsync(ListedBookFile);
            await scenario.PollAsync();
            scenario.RemoveFromClient(filesStatus, filesBody);

            await scenario.RunAsync();

            Assert.Equal(["book.m4b"], scenario.ImportedFileNames());
            Assert.Equal(ProcessingJobStatus.Completed, scenario.Status);
        }

        [Fact]
        public async Task ProcessQueueAsync_SingleFileQbittorrentItemRemovedAfterPoll_PublishesThatFile()
        {
            using var scenario = await ArrangeAsync("""[{"name":"single.m4b","priority":1}]""");
            await scenario.PollAsync();
            scenario.RemoveFromClient(HttpStatusCode.NotFound, string.Empty);

            await scenario.RunAsync();

            Assert.Equal(["single.m4b"], scenario.ImportedFileNames());
            Assert.Equal(ProcessingJobStatus.Completed, scenario.Status);
        }

        [Fact]
        public async Task ProcessQueueAsync_SingleFileTransmissionItemRemovedAfterPoll_PublishesThatFile()
        {
            // The control for the restart case below: Transmission reports no file list, and a
            // genuine single-file torrent that the poll saw as a file still recovers.
            var saveDir = await ArrangeTransmissionAsync("single.m4b", contentIsFolder: false);
            await PollTransmissionAsync(saveDir, "single.m4b");
            RemoveFromTransmission();

            var (status, imported) = await RunTransmissionAsync();

            Assert.Equal(["single.m4b"], imported);
            Assert.Equal(ProcessingJobStatus.Completed, status);
        }

        [Fact]
        public async Task ProcessQueueAsync_TransmissionFolderReplacedByAFileWhileStopped_LeavesImportBlocked()
        {
            // The poll saw BookFolder.m4b as a folder. While the app was stopped the torrent was
            // removed and a regular audio file took the folder's path, so a file now exists where
            // the content path points but it is not the torrent's payload.
            var saveDir = await ArrangeTransmissionAsync("BookFolder.m4b", contentIsFolder: true);
            await PollTransmissionAsync(saveDir, "BookFolder.m4b");
            RemoveFromTransmission();
            var contentPath = Path.Join(saveDir, "BookFolder.m4b");
            Directory.Delete(contentPath, recursive: true);
            var replacement = await FileService.GetFileAsync(saveDir, "BookFolder.m4b");

            // The recorded kind alone must block it, so even the replacement's own fingerprint is no help.
            var download = await _downloadRepository.GetByIdAsync(_transmissionDownloadId);
            await RecordedTorrentFingerprints.AddAsync(download!, ("BookFolder.m4b", replacement));
            await _downloadRepository.UpdateAsync(download!);

            var (status, imported) = await RunTransmissionAsync();

            Assert.Empty(imported);
            Assert.NotEqual(ProcessingJobStatus.Completed, status);
        }

        [Fact]
        public async Task ProcessQueueAsync_QbittorrentItemRemovedWithOnlyItsFolderRecorded_LeavesImportBlocked()
        {
            // A completion recorded before file lists were kept has its content path and nothing else.
            using var scenario = await ArrangeAsync(ListedBookFile, recordContentPath: true);
            scenario.RemoveFromClient(HttpStatusCode.NotFound, string.Empty);

            await scenario.RunAsync();

            Assert.Empty(scenario.ImportedFileNames());
            Assert.NotEqual(ProcessingJobStatus.Completed, scenario.Status);
        }

        [Theory]
        [InlineData("../other.m4b")]
        [InlineData("BookFolder/../../other.m4b")]
        [InlineData(null)]
        public async Task ProcessQueueAsync_RecordedFileNameOutsideItsFolder_LeavesImportBlocked(string? escapingName)
        {
            using var scenario = await ArrangeAsync(ListedBookFile, recordContentPath: true,
                recordedFiles: saveDir => ["book.m4b", escapingName ?? Path.Join(saveDir, "other.m4b")]);
            scenario.RemoveFromClient(HttpStatusCode.NotFound, string.Empty);

            await scenario.RunAsync();

            Assert.Empty(scenario.ImportedFileNames());
            Assert.NotEqual(ProcessingJobStatus.Completed, scenario.Status);
        }

        [Fact]
        public async Task ProcessQueueAsync_RecordedFileMissingFromDisk_LeavesImportBlocked()
        {
            using var scenario = await ArrangeAsync(ListedBookFile, recordContentPath: true,
                recordedFiles: _ => ["book.m4b", "part2.m4b"]);
            scenario.RemoveFromClient(HttpStatusCode.NotFound, string.Empty);

            await scenario.RunAsync();

            Assert.Empty(scenario.ImportedFileNames());
            Assert.NotEqual(ProcessingJobStatus.Completed, scenario.Status);
        }

        [Fact]
        public async Task ProcessQueueAsync_QbittorrentItemRemovedWithoutRecordedContentPath_DoesNotGuessFromSaveFolder()
        {
            using var scenario = await ArrangeAsync(ListedBookFile);
            scenario.RemoveFromClient(HttpStatusCode.NotFound, string.Empty);

            await scenario.RunAsync();

            Assert.Empty(scenario.ImportedFileNames());
        }

        [Fact]
        public async Task ProcessQueueAsync_QbittorrentItemRemovedWithContentPathEqualToSaveFolder_ImportsNothing()
        {
            // A multi-file torrent without a common root reports the save folder as its content path.
            using var scenario = await ArrangeAsync(ListedBookFile, recordContentPath: true, contentPathIsSaveFolder: true);
            scenario.RemoveFromClient(HttpStatusCode.NotFound, string.Empty);

            await scenario.RunAsync();

            Assert.Empty(scenario.ImportedFileNames());
        }

        [Fact]
        public async Task ProcessQueueAsync_RemovedItemWithoutTorrentHash_DoesNotRecoverFromRecordedPath()
        {
            using var scenario = await ArrangeAsync(ListedBookFile, recordContentPath: true, isTorrent: false,
                recordedFiles: _ => ["book.m4b"]);
            scenario.RemoveFromClient(HttpStatusCode.NotFound, string.Empty);

            await scenario.RunAsync();

            Assert.Empty(scenario.ImportedFileNames());
        }

        [Fact]
        public async Task ProcessQueueAsync_QbittorrentItemStillListed_PublishesFromClientFileList()
        {
            using var scenario = await ArrangeAsync(ListedBookFile);

            await scenario.RunAsync();

            Assert.Equal(["book.m4b"], scenario.ImportedFileNames());
            Assert.Equal(ProcessingJobStatus.Completed, scenario.Status);
        }

        private async Task<Scenario> ArrangeAsync(
            string listedFiles,
            bool recordContentPath = false,
            bool isTorrent = true,
            bool contentPathIsSaveFolder = false,
            Func<string, string[]>? recordedFiles = null)
        {
            // The save folder is shared with another torrent's payload, as a client's download folder is,
            // and the torrent's own folder holds an audio file the torrent does not list.
            var saveDir = FileService.GetTempDirectory("dl-save");
            var contentDir = Path.Join(saveDir, "BookFolder");
            Directory.CreateDirectory(contentDir);
            await FileService.GetFileAsync(contentDir, "book.m4b");
            await FileService.GetFileAsync(contentDir, "stray.m4b");
            await FileService.GetFileAsync(saveDir, "other.m4b");
            await FileService.GetFileAsync(saveDir, "single.m4b");
            var destRoot = FileService.GetTempDirectory("dl-dest");

            var qbittorrent = FakeQbittorrent.Start(saveDir, listedFiles);
            _services.Replace(new ServiceDescriptor(typeof(IDownloadItemService), typeof(DownloadItemService), ServiceLifetime.Singleton));
            Init();
            await AddAuthorizedRootAsync(FileService.GetTempPath());

            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(destRoot)
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            var client = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithHost("127.0.0.1")
                .WithPort(qbittorrent.Port)
                .WithType("qbittorrent")
                .WithUsername("listenarr")
                .WithPassword("listenarr")
                .Build());
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(destRoot)
                .Build());
            var download = new DownloadBuilder()
                .WithCompletedStatus(DateTime.UtcNow)
                .WithPath(saveDir)
                .WithStartDate(DateTime.UtcNow)
                .WithDownloadClientConfiguration(client)
                .WithAudiobook(audiobook)
                .Build();
            if (isTorrent)
            {
                download.SetMetadata("TorrentHash", TorrentHash);
            }

            if (recordContentPath)
            {
                download.SetMetadata("ClientContentPath", contentPathIsSaveFolder ? saveDir : contentDir);
            }

            if (recordedFiles != null)
            {
                var names = recordedFiles(saveDir);
                download.SetMetadata("ClientContentFiles", JsonSerializer.Serialize(names));
                await FingerprintAsync(download, contentDir, names);
            }

            await _downloadRepository.AddAsync(download);
            var jobId = await _provider.GetRequiredService<IDownloadProcessingJobService>().EnqueueAsync(download);
            return new Scenario(this, qbittorrent, client, download.Id, jobId, destRoot, saveDir, listedFiles);
        }

        // A hand-written record gets the fingerprints a poll would have kept, so the guard a test
        // is about decides. A recorded file that is not on disk was there when the poll saw it.
        private static async Task FingerprintAsync(Download download, string contentDir, string[] names)
        {
            var files = names
                .Select(name => (Name: name, Path: Path.IsPathRooted(name) ? name : Path.GetFullPath(Path.Join(contentDir, name))))
                .ToArray();
            var missing = files.Where(file => !File.Exists(file.Path)).ToList();
            missing.ForEach(file => File.WriteAllText(file.Path, "test"));
            await RecordedTorrentFingerprints.AddAsync(download, files);
            missing.ForEach(file => File.Delete(file.Path));
        }

        private DownloadClientConfiguration _transmission = null!;
        private string _transmissionDownloadId = null!;
        private string _transmissionJobId = null!;
        private string _transmissionDestRoot = null!;

        // A completed Transmission torrent whose payload sits in a save folder shared with another
        // torrent's audio. A folder payload holds one chapter file.
        private async Task<string> ArrangeTransmissionAsync(string contentName, bool contentIsFolder)
        {
            var saveDir = FileService.GetTempDirectory("dl-save-tr");
            if (contentIsFolder)
            {
                var contentDir = Directory.CreateDirectory(Path.Join(saveDir, contentName)).FullName;
                await FileService.GetFileAsync(contentDir, "chapter.m4b");
            }
            else
            {
                await FileService.GetFileAsync(saveDir, contentName);
            }

            await FileService.GetFileAsync(saveDir, "other.m4b");
            _transmissionDestRoot = FileService.GetTempDirectory("dl-dest-tr");

            _services.Replace(new ServiceDescriptor(typeof(IDownloadItemService), typeof(DownloadItemService), ServiceLifetime.Singleton));
            Init();
            await AddAuthorizedRootAsync(FileService.GetTempPath());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(_transmissionDestRoot)
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());

            _transmission = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithName("Transmission")
                .WithType("transmission")
                .WithHost("localhost")
                .WithPort(9091)
                .Build());
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(_transmissionDestRoot)
                .Build());
            var download = new DownloadBuilder()
                .WithCompletedStatus(DateTime.UtcNow)
                .WithPath(saveDir)
                .WithStartDate(DateTime.UtcNow)
                .WithDownloadClientConfiguration(_transmission)
                .WithAudiobook(audiobook)
                .Build();
            download.SetMetadata("TorrentHash", TorrentHash);
            await _downloadRepository.AddAsync(download);
            _transmissionDownloadId = download.Id;
            _transmissionJobId = await _provider.GetRequiredService<IDownloadProcessingJobService>().EnqueueAsync(download);
            return saveDir;
        }

        // One monitor poll while Transmission still lists the torrent. Its response carries a
        // download folder and a name and no file list.
        private async Task PollTransmissionAsync(string saveDir, string contentName)
        {
            TransmissionApi.FullQueueResponseOverride = $$"""
                { "arguments": { "torrents": [{
                    "id": 1, "hashString": "{{TorrentHash}}", "name": "{{contentName}}",
                    "percentDone": 1, "status": 6, "totalSize": 1000, "leftUntilDone": 0, "eta": -1,
                    "downloadDir": {{JsonSerializer.Serialize(saveDir)}}
                }] }, "result": "success", "tag": 3 }
                """;
            var download = await _downloadRepository.GetByIdAsync(_transmissionDownloadId);
            var previous = download!.Clone();
            var polled = await _provider.GetRequiredService<IDownloadClientGateway>()
                .FetchDownloadsAsync(_transmission, [download]);
            Assert.True(await _downloadRepository.TryUpdateFromClientPollAsync(previous, polled.Single()));
        }

        private void RemoveFromTransmission() =>
            TransmissionApi.FullQueueResponseOverride = """{ "arguments": { "torrents": [] }, "result": "success", "tag": 3 }""";

        private async Task<(ProcessingJobStatus? Status, string[] Imported)> RunTransmissionAsync()
        {
            await _provider.GetRequiredService<DownloadProcessingJobProcessor>().ProcessQueueAsync(CancellationToken.None);
            var job = await _downloadProcessingJobRepository.GetByIdAsync(_transmissionJobId);
            return (job?.Status, [.. Directory
                .GetFiles(_transmissionDestRoot, "*", SearchOption.AllDirectories)
                .Select(Path.GetFileName)
                .Order(StringComparer.Ordinal)]);
        }

        private TransmissionApiMock TransmissionApi => _provider.GetRequiredService<TransmissionApiMock>();

        private sealed class Scenario(
            DownloadProcessingJobProcessorVanishedTorrentTests owner,
            FakeQbittorrent qbittorrent,
            DownloadClientConfiguration client,
            string downloadId,
            string jobId,
            string destRoot,
            string saveDir,
            string listedFiles) : IDisposable
        {
            public ProcessingJobStatus? Status { get; private set; }

            // Records what the client reports for the torrent, as one monitor poll does. The
            // monitor's requests go through the qBittorrent API mock; the import resolver's go to
            // the fake client below.
            public async Task PollAsync()
            {
                var api = owner._provider.GetRequiredService<QbittorrentApiMock>();
                api.InfoResponseOverride = JsonSerializer.Serialize(new[]
                {
                    new
                    {
                        hash = TorrentHash,
                        name = "BookFolder",
                        progress = 1.0,
                        size = 1000L,
                        downloaded = 1000L,
                        state = "stalledUP",
                        save_path = saveDir
                    }
                });
                api.FilesResponseOverride = listedFiles;
                var download = await owner._downloadRepository.GetByIdAsync(downloadId);
                var previous = download!.Clone();
                var polled = await owner._provider.GetRequiredService<IDownloadClientGateway>()
                    .FetchDownloadsAsync(client, [download]);
                Assert.True(await owner._downloadRepository.TryUpdateFromClientPollAsync(previous, polled.Single()));
            }

            public void RemoveFromClient(HttpStatusCode filesStatus, string filesBody) => qbittorrent.Remove(filesStatus, filesBody);

            public async Task RunAsync()
            {
                await owner._provider.GetRequiredService<DownloadProcessingJobProcessor>().ProcessQueueAsync(CancellationToken.None);
                var job = await owner._downloadProcessingJobRepository.GetByIdAsync(jobId);
                Status = job?.Status;
            }

            public string[] ImportedFileNames() => [.. Directory
                .GetFiles(destRoot, "*", SearchOption.AllDirectories)
                .Select(Path.GetFileName)
                .Order(StringComparer.Ordinal)];

            public void Dispose() => qbittorrent.Dispose();
        }

        private sealed class FakeQbittorrent : IDisposable
        {
            private readonly HttpListener _listener;
            private readonly string _propertiesBody;
            private (HttpStatusCode Status, string Body) _files;

            private FakeQbittorrent(HttpListener listener, int port, string saveDir, string listedFiles)
            {
                _listener = listener;
                Port = port;
                _propertiesBody = JsonSerializer.Serialize(new { save_path = saveDir });
                _files = (HttpStatusCode.OK, listedFiles);
            }

            public int Port { get; }

            public static FakeQbittorrent Start(string saveDir, string listedFiles)
            {
                for (var attempt = 0; attempt < 20; attempt++)
                {
                    var port = Random.Shared.Next(20000, 60000);
                    var listener = new HttpListener();
                    listener.Prefixes.Add($"http://127.0.0.1:{port}/");
                    try
                    {
                        listener.Start();
                    }
                    catch (HttpListenerException)
                    {
                        listener.Close();
                        continue;
                    }

                    var fake = new FakeQbittorrent(listener, port, saveDir, listedFiles);
                    _ = fake.ServeAsync();
                    return fake;
                }

                throw new InvalidOperationException("No free loopback port for the fake qBittorrent");
            }

            // The client forgets the torrent, so its files request answers as for an unknown hash.
            public void Remove(HttpStatusCode filesStatus, string filesBody) => _files = (filesStatus, filesBody);

            private async Task ServeAsync()
            {
                while (_listener.IsListening)
                {
                    HttpListenerContext context;
                    try
                    {
                        context = await _listener.GetContextAsync();
                    }
                    catch (Exception ex) when (ex is HttpListenerException or ObjectDisposedException)
                    {
                        return;
                    }

                    var path = context.Request.Url!.AbsolutePath;
                    var (status, body) = path.EndsWith("/auth/login") ? (HttpStatusCode.OK, "Ok.")
                        : path.EndsWith("/torrents/files") ? _files
                        : path.EndsWith("/torrents/properties") ? (HttpStatusCode.OK, _propertiesBody)
                        : (HttpStatusCode.NotFound, string.Empty);
                    var bytes = Encoding.UTF8.GetBytes(body);
                    context.Response.StatusCode = (int)status;
                    await context.Response.OutputStream.WriteAsync(bytes);
                    context.Response.Close();
                }
            }

            public void Dispose() => _listener.Close();
        }
    }
}
