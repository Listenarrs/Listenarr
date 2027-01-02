using System.Net;
using System.Text;
using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;

namespace Listenarr.Tests.Features.Infrastructure.Downloads.Processing
{
    /// <summary>
    /// The monitor saw a completed torrent, the app stopped, and the client dropped the torrent. On
    /// restart its import may publish the recorded files only if they are still the ones it saw.
    /// </summary>
    [Trait("Name", "DownloadProcessingJobProcessorReplacedTorrentTests")]
    [Trait("Category", "DownloadProcessingJob")]
    public class DownloadProcessingJobProcessorReplacedTorrentTests : BaseTests
    {
        private const string TorrentHash = "0123456789abcdef0123456789abcdef01234567";
        private const string Original = "original audio";
        private const string SameSizeReplacement = "replaced audio";

        private string saveDir = null!;
        private string destRoot = null!;
        private DownloadClientConfiguration client = null!;
        private string downloadId = null!;
        private string jobId = null!;

        public static TheoryData<string, bool> Replacements => new()
        {
            { SameSizeReplacement, true },
            { SameSizeReplacement, false },
            { "a replacement of another size", true },
            { "a replacement of another size", false }
        };

        [Fact]
        public async Task QbittorrentFolder_UnchangedAfterRestart_IsImported()
        {
            using var qbittorrent = RemovedTorrentQbittorrent.Start();
            await ArrangeQbittorrentFolderAsync(qbittorrent.Port);

            await RestartAndImportAsync();

            await AssertImportedAsync("book.m4b");
        }

        [Theory]
        [MemberData(nameof(Replacements))]
        public async Task QbittorrentFolder_FileReplacedWhileStopped_LeavesImportBlocked(string replacement, bool keepsTime)
        {
            using var qbittorrent = RemovedTorrentQbittorrent.Start();
            var file = await ArrangeQbittorrentFolderAsync(qbittorrent.Port);
            await ReplaceAsync(file, replacement, keepsTime);

            await RestartAndImportAsync();

            await AssertBlockedAsync();
        }

        [Theory]
        [InlineData("missingFiles", 1.0, true)]
        [InlineData("missingFiles", 1.0, false)]
        [InlineData("error", 1.0, true)]
        [InlineData("error", 1.0, false)]
        [InlineData("checkingUP", 0.4, true)]
        [InlineData("checkingUP", 0.4, false)]
        public async Task QbittorrentFolder_PolledWhileTheClientDoubtsItsFiles_KeepsTheEarlierFingerprint(
            string state, double progress, bool isReplaced)
        {
            // qBittorrent still counts every byte as downloaded in these states, so a poll in one of
            // them must not take a replaced file for the torrent's own. The import is waiting for a
            // retry, which a failed state does not end.
            using var qbittorrent = RemovedTorrentQbittorrent.Start();
            var file = await ArrangeQbittorrentFolderAsync(qbittorrent.Port);
            if (isReplaced)
            {
                await ReplaceAsync(file, SameSizeReplacement, keepsTime: false);
            }

            await SaveAsync(download => download.Importing());
            ReportFromQbittorrent(state, progress);
            await PollAsync();

            await RestartAndImportAsync();

            await (isReplaced ? AssertBlockedAsync() : AssertImportedAsync("book.m4b"));
        }

        [Fact]
        public async Task TransmissionSingleFile_UnchangedAfterRestart_IsImported()
        {
            await ArrangeTransmissionSingleFileAsync();

            await RestartAndImportAsync();

            await AssertImportedAsync("single.m4b");
        }

        [Theory]
        [MemberData(nameof(Replacements))]
        public async Task TransmissionSingleFile_ReplacedWhileStopped_LeavesImportBlocked(string replacement, bool keepsTime)
        {
            var file = await ArrangeTransmissionSingleFileAsync();
            await ReplaceAsync(file, replacement, keepsTime);

            await RestartAndImportAsync();

            await AssertBlockedAsync();
        }

        private async Task<string> ArrangeQbittorrentFolderAsync(int port)
        {
            await ArrangeAsync(new DownloadClientConfigurationBuilder()
                .WithHost("127.0.0.1")
                .WithPort(port)
                .WithType("qbittorrent")
                .WithUsername("listenarr")
                .WithPassword("listenarr")
                .Build());
            var contentDir = Directory.CreateDirectory(Path.Join(saveDir, "BookFolder")).FullName;
            var file = await FileService.GetFileAsync(contentDir, "book.m4b", Original);

            ReportFromQbittorrent("stalledUP", progress: 1.0);
            await PollAsync();
            return file;
        }

        // The monitor's requests go to this mock; the import resolver's go to the fake client.
        private void ReportFromQbittorrent(string state, double progress)
        {
            var api = _provider.GetRequiredService<QbittorrentApiMock>();
            api.InfoResponseOverride = JsonSerializer.Serialize(new[]
            {
                new
                {
                    hash = TorrentHash,
                    name = "BookFolder",
                    progress,
                    size = 1000L,
                    downloaded = 1000L,
                    state,
                    save_path = saveDir
                }
            });
            api.FilesResponseOverride = """[{"name":"BookFolder/book.m4b","priority":1}]""";
        }

        private async Task<string> ArrangeTransmissionSingleFileAsync()
        {
            await ArrangeAsync(new DownloadClientConfigurationBuilder()
                .WithName("Transmission")
                .WithType("transmission")
                .WithHost("localhost")
                .WithPort(9091)
                .Build());
            var file = await FileService.GetFileAsync(saveDir, "single.m4b", Original);

            // Transmission reports a download folder and a name, and no file list.
            _provider.GetRequiredService<TransmissionApiMock>().FullQueueResponseOverride = $$"""
                { "arguments": { "torrents": [{
                    "id": 1, "hashString": "{{TorrentHash}}", "name": "single.m4b",
                    "percentDone": 1, "status": 6, "totalSize": 1000, "leftUntilDone": 0, "eta": -1,
                    "downloadDir": {{JsonSerializer.Serialize(saveDir)}}
                }] }, "result": "success", "tag": 3 }
                """;
            await PollAsync();
            return file;
        }

        private async Task ArrangeAsync(DownloadClientConfiguration configuration)
        {
            saveDir = FileService.GetTempDirectory("dl-save");
            destRoot = FileService.GetTempDirectory("dl-dest");
            await InitWithSqliteDatabaseAsync(builder => builder.WithSingleton<IDownloadItemService, DownloadItemService>());
            await AddAuthorizedRootAsync(FileService.GetTempPath());
            await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .WithOutputPath(destRoot)
                .WithCopyFileOnCompleted()
                .WithoutMetadataProcessing()
                .Build());
            client = await _downloadClientConfigurationRepository.SaveAsync(configuration);
            var audiobook = await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(destRoot)
                .Build());
            var download = new DownloadBuilder()
                .WithCompletedStatus(DateTime.UtcNow)
                .WithPath(saveDir)
                .WithStartDate(DateTime.UtcNow)
                .WithDownloadClientConfiguration(client)
                .WithAudiobook(audiobook)
                .WithTorrentHash(TorrentHash)
                .Build();
            await _downloadRepository.AddAsync(download);
            downloadId = download.Id;
            jobId = await _provider.GetRequiredService<IDownloadProcessingJobService>().EnqueueAsync(download);
        }

        private async Task SaveAsync(Action<Download> change)
        {
            var download = await _downloadRepository.GetByIdAsync(downloadId);
            change(download!);
            await _downloadRepository.UpdateAsync(download!);
        }

        // One monitor poll while the client still lists the torrent.
        private async Task PollAsync()
        {
            var download = await _downloadRepository.GetByIdAsync(downloadId);
            var previous = download!.Clone();
            var polled = await _provider.GetRequiredService<IDownloadClientGateway>().FetchDownloadsAsync(client, [download]);
            Assert.True(await _downloadRepository.TryUpdateFromClientPollAsync(previous, polled.Single()));
        }

        private static async Task ReplaceAsync(string file, string content, bool keepsTime)
        {
            var recordedTime = File.GetLastWriteTimeUtc(file);
            await File.WriteAllTextAsync(file, content);
            File.SetLastWriteTimeUtc(file, keepsTime ? recordedTime : recordedTime.AddHours(1));
        }

        // New services on the same database file: nothing the poll kept in memory survives.
        private async Task RestartAndImportAsync()
        {
            Init();
            _provider.GetRequiredService<TransmissionApiMock>().FullQueueResponseOverride =
                """{ "arguments": { "torrents": [] }, "result": "success", "tag": 3 }""";
            await _provider.GetRequiredService<DownloadProcessingJobProcessor>().ProcessQueueAsync(CancellationToken.None);
        }

        private async Task AssertImportedAsync(string fileName)
        {
            var imported = Assert.Single(ImportedFiles());
            Assert.Equal(fileName, Path.GetFileName(imported));
            Assert.Equal(Original, await File.ReadAllTextAsync(imported));
            Assert.Equal(ProcessingJobStatus.Completed, (await _downloadProcessingJobRepository.GetByIdAsync(jobId))!.Status);
        }

        private async Task AssertBlockedAsync()
        {
            Assert.Empty(ImportedFiles());
            Assert.NotEqual(ProcessingJobStatus.Completed, (await _downloadProcessingJobRepository.GetByIdAsync(jobId))!.Status);
        }

        private string[] ImportedFiles() => Directory.GetFiles(destRoot, "*", SearchOption.AllDirectories);

        // A qBittorrent that accepts a login and does not know the torrent.
        private sealed class RemovedTorrentQbittorrent(HttpListener listener, int port) : IDisposable
        {
            public int Port => port;

            public static RemovedTorrentQbittorrent Start()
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

                    var fake = new RemovedTorrentQbittorrent(listener, port);
                    _ = fake.ServeAsync();
                    return fake;
                }

                throw new InvalidOperationException("No free loopback port for the fake qBittorrent");
            }

            private async Task ServeAsync()
            {
                while (listener.IsListening)
                {
                    HttpListenerContext context;
                    try
                    {
                        context = await listener.GetContextAsync();
                    }
                    catch (Exception ex) when (ex is HttpListenerException or ObjectDisposedException)
                    {
                        return;
                    }

                    var isLogin = context.Request.Url!.AbsolutePath.EndsWith("/auth/login", StringComparison.Ordinal);
                    context.Response.StatusCode = (int)(isLogin ? HttpStatusCode.OK : HttpStatusCode.NotFound);
                    await context.Response.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(isLogin ? "Ok." : string.Empty));
                    context.Response.Close();
                }
            }

            public void Dispose() => listener.Close();
        }
    }
}
