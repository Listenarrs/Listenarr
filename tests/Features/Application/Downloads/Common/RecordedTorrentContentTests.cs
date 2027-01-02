using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;

namespace Listenarr.Tests.Features.Application.Downloads.Common
{
    /// <summary>
    /// A monitor poll records the files a torrent's client lists under its content path, so a
    /// removed torrent is later recovered from those files and not from whatever its folder holds.
    /// </summary>
    [Trait("Name", "RecordedTorrentContentTests")]
    [Trait("Category", "DownloadClientGateway")]
    public class RecordedTorrentContentTests : BaseTests
    {
        private const string TorrentHash = "0123456789abcdef0123456789abcdef01234567";

        private IDownloadClientGateway gateway = null!;
        private DownloadCLientAdapterMock adapter = null!;
        private DownloadClientConfiguration client = null!;
        private string contentDir = null!;
        private readonly Mock<ILogger<DownloadClientGateway>> logger = new();

        public override async Task InitializeAsync()
        {
            Init(services => services.WithSingleton(logger.Object));
            gateway = _provider.GetRequiredService<IDownloadClientGateway>();
            client = new DownloadClientConfigurationBuilder()
                .WithType("mock")
                .Build();
            adapter = (DownloadCLientAdapterMock)((DownloadClientGateway)gateway).ResolveAdapter(client);

            // The folder holds the listed file and an audio file the torrent does not list.
            contentDir = Path.Join(FileService.GetTempDirectory("recorded-content"), "BookFolder");
            Directory.CreateDirectory(contentDir);
            await FileService.GetFileAsync(contentDir, "book.m4b");
            await FileService.GetFileAsync(contentDir, "stray.m4b");
        }

        [Fact]
        public async Task FetchDownloadsAsync_ClientListsFiles_RecordsTheirNamesUnderTheContentPath()
        {
            adapter.QueueItemsMock = [PolledItem(Path.Join(contentDir, "book.m4b"))];

            var polled = await gateway.FetchDownloadsAsync(client, [Torrent()]);

            Assert.Equal("""["book.m4b"]""", polled.Single().GetMetadataString("ClientContentFiles"));
        }

        [Fact]
        public async Task FetchDownloadsAsync_ContentPathWithoutClientFileList_DoesNotRecordTheFolderContents()
        {
            // A poll that reports a folder and no file list, as Transmission's does. The gateway
            // fills the item's files from that folder, which also holds the unlisted file.
            adapter.QueueItemsMock = [PolledItem()];
            var download = Torrent();
            download.SetMetadata("ClientContentFiles", """["book.m4b"]""");

            var polled = await gateway.FetchDownloadsAsync(client, [download]);

            Assert.Null(polled.Single().GetMetadataString("ClientContentFiles"));
        }

        [Fact]
        public async Task FetchDownloadsAsync_PollWithoutContentPath_KeepsTheRecordedList()
        {
            adapter.QueueItemsMock = [new QueueItemBuilder().WithId(TorrentHash).WithStatus("completed").Build()];
            var download = Torrent();
            download.SetMetadata("ClientContentPath", contentDir);
            download.SetMetadata("ClientContentFiles", """["book.m4b"]""");

            var polled = await gateway.FetchDownloadsAsync(client, [download]);

            Assert.Equal(contentDir, polled.Single().GetMetadataString("ClientContentPath"));
            Assert.Equal("""["book.m4b"]""", polled.Single().GetMetadataString("ClientContentFiles"));
        }

        [Fact]
        public async Task FetchDownloadsAsync_ContentPathIsAFolder_RecordsItAsADirectory()
        {
            adapter.QueueItemsMock = [PolledItem()];

            var polled = await gateway.FetchDownloadsAsync(client, [Torrent()]);

            Assert.Equal("Directory", polled.Single().GetMetadataString("ClientContentPathKind"));
        }

        [Fact]
        public async Task FetchDownloadsAsync_ContentPathIsAFile_RecordsItAsAFile()
        {
            adapter.QueueItemsMock = [PolledItemAt(Path.Join(contentDir, "book.m4b"))];

            var polled = await gateway.FetchDownloadsAsync(client, [Torrent()]);

            Assert.Equal("File", polled.Single().GetMetadataString("ClientContentPathKind"));
        }

        [Fact]
        public async Task FetchDownloadsAsync_ContentPathChangesToOneNotOnDisk_ForgetsTheRecordedKind()
        {
            // The kind belongs to the path it was observed on, so a new path that the poll cannot
            // see on disk leaves the kind unknown rather than inheriting the old one.
            adapter.QueueItemsMock = [PolledItemAt(Path.Join(contentDir, "missing.m4b"))];
            var download = Torrent();
            download.SetMetadata("ClientContentPath", Path.Join(contentDir, "book.m4b"));
            download.SetMetadata("ClientContentPathKind", "File");

            var polled = await gateway.FetchDownloadsAsync(client, [download]);

            Assert.Null(polled.Single().GetMetadataString("ClientContentPathKind"));
        }

        [Fact]
        public async Task FetchDownloadsAsync_PollWithoutContentPath_KeepsTheRecordedKind()
        {
            adapter.QueueItemsMock = [new QueueItemBuilder().WithId(TorrentHash).WithStatus("completed").Build()];
            var download = Torrent();
            download.SetMetadata("ClientContentPath", contentDir);
            download.SetMetadata("ClientContentPathKind", "Directory");

            var polled = await gateway.FetchDownloadsAsync(client, [download]);

            Assert.Equal("Directory", polled.Single().GetMetadataString("ClientContentPathKind"));
        }

        [Theory]
        [InlineData(new[] { "book.m4b" }, new[] { "book.m4b" })]
        [InlineData(new[] { "book.m4b", "part2.m4b" }, new string[0])]
        public async Task GetQueueItemAsync_RemovedTorrent_ReturnsOnlyRecordedFilesThatAreAllOnDisk(
            string[] recordedFiles,
            string[] expectedFiles)
        {
            // Every listed file is on disk for the poll; those that are not expected back are gone after it.
            foreach (var name in recordedFiles)
            {
                await FileService.GetFileAsync(contentDir, name);
            }

            var download = await PollAsync(PolledItem([.. recordedFiles.Select(name => Path.Join(contentDir, name))]));
            foreach (var name in expectedFiles.Length == 0 ? recordedFiles.Skip(1) : [])
            {
                File.Delete(Path.Join(contentDir, name));
            }

            var item = await GetRemovedItemAsync(download);

            Assert.Equal(expectedFiles.Select(name => Path.Join(contentDir, name)), item.SourceFiles);
            Assert.Equal(expectedFiles.Length == 0 ? 1 : 0, CountWarnings());
        }

        [Fact]
        public async Task GetQueueItemAsync_RemovedTorrentWithRecordedList_DoesNotImportAFileReplacingItsFolder()
        {
            // The recorded folder was removed with its torrent and a regular audio file now sits at
            // the folder's path. The recorded list names a file under that folder, so it decides.
            var replacedPath = Path.Join(Path.GetDirectoryName(contentDir)!, "Replaced.m4b");
            Directory.CreateDirectory(replacedPath);
            var chapter = await FileService.GetFileAsync(replacedPath, "Chapter.m4b");
            var download = RecordedTorrent(replacedPath, """["Chapter.m4b"]""");
            await RecordedTorrentFingerprints.AddAsync(download, ("Chapter.m4b", chapter));
            Directory.Delete(replacedPath, recursive: true);
            await FileService.GetFileAsync(Path.GetDirectoryName(replacedPath)!, "Replaced.m4b");

            var item = await GetRemovedItemAsync(download);

            Assert.Empty(item.SourceFiles);
            Assert.Null(item.ContentPath);
            Assert.Equal(1, CountWarnings());
        }

        [Fact]
        public async Task GetQueueItemAsync_RemovedTorrentRecordedAsSingleFile_ReturnsThatFile()
        {
            // A single-file torrent is recorded without a list; its content path is the file, and
            // the poll saw a file there.
            var singleFile = Path.Join(contentDir, "book.m4b");

            var item = await GetRemovedItemAsync(await PollAsync(PolledItemAt(singleFile)));

            Assert.Equal([singleFile], item.SourceFiles);
        }

        [Theory]
        [InlineData("Directory")]
        [InlineData(null)]
        [InlineData("Unexpected")]
        public async Task GetQueueItemAsync_RemovedTorrentNotRecordedAsSingleFile_DoesNotImportAFileAtItsPath(string? recordedKind)
        {
            // A client that reports no file list (Transmission) records a folder without one. A
            // regular file now at that path is not the torrent's payload, and a record from before
            // the kind was kept cannot tell, so both stay blocked, even if the file there matches a
            // fingerprint.
            var replacedPath = Path.Join(Path.GetDirectoryName(contentDir)!, "BookFolder.m4b");
            await FileService.GetFileAsync(Path.GetDirectoryName(replacedPath)!, "BookFolder.m4b");

            var download = RecordedTorrent(replacedPath, null, recordedKind);
            await RecordedTorrentFingerprints.AddAsync(download, ("BookFolder.m4b", replacedPath));

            var item = await GetRemovedItemAsync(download);

            Assert.Empty(item.SourceFiles);
            Assert.Null(item.ContentPath);
        }

        [Fact]
        public async Task GetQueueItemAsync_RemovedTorrentWithNestedRecordedFile_ReturnsIt()
        {
            var discDir = Directory.CreateDirectory(Path.Join(contentDir, "Disc 1")).FullName;
            var track = await FileService.GetFileAsync(discDir, "track.m4b");

            var item = await GetRemovedItemAsync(await PollAsync(PolledItem(track)));

            Assert.Equal([Path.Join(contentDir, "Disc 1", "track.m4b")], item.SourceFiles);
        }

        private async Task<Download> PollAsync(QueueItem polledItem)
        {
            adapter.QueueItemsMock = [polledItem];
            return (await gateway.FetchDownloadsAsync(client, [Torrent()])).Single();
        }

        // The client no longer lists the torrent, so it reports neither files nor a content path.
        private async Task<QueueItem> GetRemovedItemAsync(Download download)
        {
            adapter.QueueItemMock = new QueueItem { SourceFiles = [] };
            return await gateway.GetQueueItemAsync(client, download, new QueueItem());
        }

        // A blocked recovery logs one warning. A file that is simply gone must not add a second
        // one that reports it as unreadable.
        private int CountWarnings() => logger.Invocations.Count(call =>
            call.Method.Name == nameof(ILogger.Log) && call.Arguments[0] is LogLevel.Warning);

        private Download RecordedTorrent(string recordedPath, string? recordedFilesJson, string? recordedKind = null)
        {
            var download = new DownloadBuilder()
                .WithExternalId(TorrentHash)
                .WithTorrentHash(TorrentHash)
                .WithPath(Path.GetDirectoryName(contentDir)!)
                .Build();
            download.SetMetadata("ClientContentPath", recordedPath);
            if (recordedFilesJson != null)
            {
                download.SetMetadata("ClientContentFiles", recordedFilesJson);
            }

            if (recordedKind != null)
            {
                download.SetMetadata("ClientContentPathKind", recordedKind);
            }

            return download;
        }

        private QueueItem PolledItem(params string[] listedFiles) => PolledItemAt(contentDir, listedFiles);

        private QueueItem PolledItemAt(string contentPath, params string[] listedFiles)
        {
            var builder = new QueueItemBuilder()
                .WithId(TorrentHash)
                .WithRemotePath(Path.GetDirectoryName(contentDir)!)
                .WithContentPath(contentPath)
                .WithStatus("completed");
            foreach (var file in listedFiles)
            {
                builder.WithSourceFile(file);
            }

            return builder.Build();
        }

        private static Download Torrent() => new DownloadBuilder()
            .WithExternalId(TorrentHash)
            .WithTorrentHash(TorrentHash)
            .Build();
    }
}
