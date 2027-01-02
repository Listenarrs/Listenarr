using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;

namespace Listenarr.Tests.Features.Application.Downloads.Common
{
    /// <summary>
    /// A monitor poll fingerprints a completed torrent's files while its client still lists it, and
    /// a removed torrent is recovered only from files that still match. A file that took the name
    /// of a recorded one, or that was never fingerprinted, stays blocked for manual review.
    /// </summary>
    [Trait("Name", "RecordedTorrentContentFingerprintTests")]
    [Trait("Category", "DownloadClientGateway")]
    public class RecordedTorrentContentFingerprintTests : BaseTests
    {
        private const string TorrentHash = "0123456789abcdef0123456789abcdef01234567";
        private const string FingerprintsKey = "ClientContentFingerprints";

        private static readonly DateTime RecordedTime = new(2024, 5, 1, 12, 0, 0, DateTimeKind.Utc);

        private IDownloadClientGateway gateway = null!;
        private DownloadCLientAdapterMock adapter = null!;
        private DownloadClientConfiguration client = null!;
        private string saveDir = null!;
        private string contentDir = null!;
        private string bookFile = null!;
        private Func<string, Stream> openRead = null!;
        private int reads;

        public override async Task InitializeAsync()
        {
            // The real disk, with the reads counted and replaceable.
            var local = new LocalFileSystem();
            openRead = local.OpenSharedRead;
            var disk = new Mock<IFileSystem>();
            disk.Setup(f => f.FileExists(It.IsAny<string>())).Returns<string>(local.FileExists);
            disk.Setup(f => f.DirectoryExists(It.IsAny<string>())).Returns<string>(local.DirectoryExists);
            disk.Setup(f => f.GetFileLength(It.IsAny<string>())).Returns<string>(local.GetFileLength);
            disk.Setup(f => f.GetLastWriteTimeUtc(It.IsAny<string>())).Returns<string>(local.GetLastWriteTimeUtc);
            disk.Setup(f => f.IsReparsePoint(It.IsAny<string>())).Returns<string>(local.IsReparsePoint);
            disk.Setup(f => f.OpenSharedRead(It.IsAny<string>())).Returns<string>(path =>
            {
                reads++;
                return openRead(path);
            });
            Init(services => services.WithSingleton(disk.Object));

            gateway = _provider.GetRequiredService<IDownloadClientGateway>();
            client = new DownloadClientConfigurationBuilder()
                .WithType("mock")
                .Build();
            adapter = (DownloadCLientAdapterMock)((DownloadClientGateway)gateway).ResolveAdapter(client);

            saveDir = FileService.GetTempDirectory("fingerprinted-content");
            contentDir = Directory.CreateDirectory(Path.Join(saveDir, "BookFolder")).FullName;
            bookFile = await WriteAsync(Path.Join(contentDir, "book.m4b"), "original");
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task RemovedTorrent_UnchangedFile_IsRecovered(bool isFolder)
        {
            var download = await PollAsync(Torrent(), BookItem(isFolder));

            var item = await GetRemovedItemAsync(download);

            Assert.Equal([bookFile], item.SourceFiles);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task RemovedTorrent_FileReplacedWithSameNameSizeAndTime_StaysBlocked(bool isFolder)
        {
            var download = await PollAsync(Torrent(), BookItem(isFolder));
            await WriteAsync(bookFile, "replaced");

            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_FileReplacedWithAnotherSize_StaysBlockedWithoutReadingIt()
        {
            var download = await PollAsync(Torrent(), BookItem());
            await WriteAsync(bookFile, "a longer replacement");
            reads = 0;

            await AssertBlockedAsync(download);

            Assert.Equal(0, reads);
        }

        [Theory]
        [InlineData(3600, false)]
        [InlineData(-3600, false)]
        [InlineData(1, true)]
        public async Task RemovedTorrent_SameBytesWithAnotherTime_IsRecoveredOnlyWithinTheToleratedRounding(
            int secondsLater, bool recovered)
        {
            // Some filesystems keep times to two seconds, so a remount may round a recorded time.
            var download = await PollAsync(Torrent(), BookItem());
            File.SetLastWriteTimeUtc(bookFile, RecordedTime.AddSeconds(secondsLater));

            var item = await GetRemovedItemAsync(download);

            Assert.Equal(recovered ? [bookFile] : [], item.SourceFiles);
        }

        [Theory]
        [InlineData(0)]
        [InlineData(256 * 1024)]
        [InlineData(512 * 1024)]
        [InlineData(768 * 1024)]
        [InlineData(1024 * 1024 - 1)]
        public async Task RemovedTorrent_LargeFileDiffersInASampledWindow_StaysBlocked(int offset)
        {
            var bytes = new byte[1024 * 1024];
            await WriteAsync(bookFile, bytes);
            var download = await PollAsync(Torrent(), BookItem());
            bytes[offset] = 1;
            await WriteAsync(bookFile, bytes);

            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_LargeUnchangedFile_IsRecoveredFromFiveSamples()
        {
            await WriteAsync(bookFile, new byte[1024 * 1024]);
            var counting = new List<CountingStream>();
            var open = openRead;
            openRead = path =>
            {
                counting.Add(new CountingStream(open(path)));
                return counting[^1];
            };
            var download = await PollAsync(Torrent(), BookItem());

            Assert.Equal(5 * 64 * 1024, Assert.Single(counting).BytesRead);
            Assert.Equal([bookFile], (await GetRemovedItemAsync(download)).SourceFiles);
        }

        [Theory]
        [InlineData(100 * 1024)]
        [InlineData(320 * 1024 - 1)]
        public async Task RemovedTorrent_SmallFileDiffersAnywhere_StaysBlocked(int offset)
        {
            var bytes = new byte[320 * 1024];
            await WriteAsync(bookFile, bytes);
            var download = await PollAsync(Torrent(), BookItem());
            bytes[offset] = 1;
            await WriteAsync(bookFile, bytes);

            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_OneOfSeveralFilesReplaced_StaysBlocked()
        {
            var second = await WriteAsync(Path.Join(contentDir, "part2.m4b"), "original");
            var download = await PollAsync(Torrent(), PolledItem(contentDir, bookFile, second));
            await WriteAsync(second, "replaced");

            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_ListedFileMissing_StaysBlocked()
        {
            var second = await WriteAsync(Path.Join(contentDir, "part2.m4b"), "original");
            var download = await PollAsync(Torrent(), PolledItem(contentDir, bookFile, second));
            File.Delete(second);

            await AssertBlockedAsync(download);
        }

        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData("not json")]
        [InlineData("null")]
        [InlineData("[]")]
        [InlineData("[null]")]
        public async Task RemovedTorrent_WithoutAUsableFingerprint_StaysBlocked(string? fingerprints)
        {
            // A torrent recorded before fingerprints were kept has its names and nothing to compare.
            var download = await PollAsync(Torrent(), BookItem());
            download.Metadata.Remove(FingerprintsKey);
            if (fingerprints != null)
            {
                download.SetMetadata(FingerprintsKey, fingerprints);
            }

            await AssertBlockedAsync(download);
        }

        [Theory]
        [InlineData("""["book.m4b"]""")]
        [InlineData("""["book.m4b","part2.m4b","part3.m4b"]""")]
        [InlineData("""["book.m4b","part3.m4b"]""")]
        public async Task RemovedTorrent_RecordedNamesDifferFromTheFingerprintedOnes_StaysBlocked(string recordedNames)
        {
            var second = await WriteAsync(Path.Join(contentDir, "part2.m4b"), "original");
            await WriteAsync(Path.Join(contentDir, "part3.m4b"), "original");
            var download = await PollAsync(Torrent(), PolledItem(contentDir, bookFile, second));
            download.SetMetadata("ClientContentFiles", recordedNames);

            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_FingerprintedNameOutsideItsFolder_StaysBlocked()
        {
            // The file outside the folder matches the fingerprint, so only its name can block it.
            await WriteAsync(Path.Join(saveDir, "other.m4b"), "original");
            var download = await PollAsync(Torrent(), BookItem());
            foreach (var key in new[] { "ClientContentFiles", FingerprintsKey })
            {
                download.SetMetadata(key, download.GetMetadataString(key)!.Replace("book.m4b", "../other.m4b"));
            }

            await AssertBlockedAsync(download);
        }

        [FileLinkTheory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task RemovedTorrent_FileIsASymbolicLink_StaysBlocked(bool isFolder)
        {
            // The size and time of a link describe the link, so they cannot show that its target changed.
            var target = await WriteAsync(Path.Join(saveDir, "target.m4b"), "original");
            File.Delete(bookFile);
            File.CreateSymbolicLink(bookFile, target);

            var download = await PollAsync(Torrent(), BookItem(isFolder));

            Assert.Null(download.GetMetadataString(FingerprintsKey));
            Assert.Equal(0, reads);
            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_AlreadyImported_IsNotReadAgain()
        {
            // Cleanup asks for the item of an imported download on every cycle and needs only the
            // client's permission, so it must not read the files each time.
            var download = await PollAsync(Torrent(), BookItem());
            download.Imported();
            reads = 0;

            await AssertBlockedAsync(download);

            Assert.Equal(0, reads);
        }

        [Fact]
        public async Task RemovedTorrent_UnreadableFile_StaysBlocked()
        {
            var download = await PollAsync(Torrent(), BookItem());
            openRead = _ => throw new IOException("synthetic read failure");

            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_FileChangesWhileVerifying_StaysBlocked()
        {
            // The bytes read still match, so only the change during the read can block it.
            var download = await PollAsync(Torrent(), BookItem());
            var open = openRead;
            openRead = path =>
            {
                var stream = open(path);
                File.SetLastWriteTimeUtc(path, RecordedTime.AddMinutes(1));
                return stream;
            };

            await AssertBlockedAsync(download);
        }

        [Fact]
        public async Task RemovedTorrent_CanceledWhileVerifying_PropagatesTheCancellation()
        {
            var download = await PollAsync(Torrent(), BookItem());
            using var cancellation = new CancellationTokenSource();
            var open = openRead;
            openRead = path =>
            {
                cancellation.Cancel();
                return open(path);
            };

            await Assert.ThrowsAnyAsync<OperationCanceledException>(
                () => GetRemovedItemAsync(download, cancellation.Token));
        }

        [Fact]
        public async Task Poll_IncompleteTorrent_FingerprintsNothing()
        {
            var polled = await PollAsync(Torrent(), BookItem(status: "downloading"));

            Assert.Null(polled.GetMetadataString(FingerprintsKey));
            Assert.Equal(0, reads);
        }

        [Theory]
        [InlineData("queued", 100.0, true)]
        [InlineData("unknown", 100.0, true)]
        [InlineData("seeding", 40.0, false)]
        [InlineData("checking", 40.0, false)]
        [InlineData("failed", 100.0, false)]
        [InlineData("error", 100.0, false)]
        public async Task Poll_AllBytesTransferred_FingerprintsOnlyWhenTheClientAlsoHasTheFiles(
            string status, double progress, bool fingerprinted)
        {
            // The transferred bytes of a torrent stay complete while its client rechecks it or finds
            // its files gone. A complete torrent waiting for a seeding slot is only reported as queued.
            var item = new QueueItemBuilder()
                .WithId(TorrentHash)
                .WithRemotePath(saveDir)
                .WithContentPath(contentDir)
                .WithSourceFile(bookFile)
                .WithStatus(status)
                .WithProgress(progress)
                .WithTransfer(size: 1000, downloaded: 1000)
                .Build();

            var polled = await PollAsync(Torrent(), item);

            Assert.Equal(fingerprinted, polled.GetMetadataString(FingerprintsKey) != null);
        }

        [Fact]
        public async Task Poll_MovedTorrent_FingerprintsNothing()
        {
            var polled = await PollAsync(Torrent(DownloadStatus.Moved), BookItem());

            Assert.Null(polled.GetMetadataString(FingerprintsKey));
            Assert.Equal(0, reads);
        }

        [Fact]
        public async Task Poll_ContentPathIsTheSaveFolder_FingerprintsNothing()
        {
            // Such a path is never recovered from, so reading its files would be wasted.
            var polled = await PollAsync(Torrent(), PolledItem(saveDir, bookFile));

            Assert.Null(polled.GetMetadataString(FingerprintsKey));
            Assert.Equal(0, reads);
        }

        [Fact]
        public async Task Poll_FolderWithoutAClientFileList_FingerprintsNothing()
        {
            var polled = await PollAsync(Torrent(), PolledItem(contentDir));

            Assert.Null(polled.GetMetadataString(FingerprintsKey));
            Assert.Equal(0, reads);
        }

        [Fact]
        public async Task Poll_UnchangedFiles_AreNotReadAgain()
        {
            var download = await PollAsync(Torrent(), BookItem());
            var recorded = download.GetMetadataString(FingerprintsKey);
            Assert.Equal(1, reads);

            var polledAgain = await PollAsync(download, BookItem());

            Assert.Equal(1, reads);
            Assert.Equal(recorded, polledAgain.GetMetadataString(FingerprintsKey));
        }

        [Fact]
        public async Task Poll_FileChangedWhileStillListed_IsFingerprintedAgain()
        {
            var download = await PollAsync(Torrent(), BookItem());
            await WriteAsync(bookFile, "a longer original");

            await PollAsync(download, BookItem());

            Assert.Equal([bookFile], (await GetRemovedItemAsync(download)).SourceFiles);
        }

        [Fact]
        public async Task Poll_ReadFails_KeepsTheEarlierFingerprint()
        {
            var download = await PollAsync(Torrent(), BookItem());
            var recorded = download.GetMetadataString(FingerprintsKey);
            Assert.NotNull(recorded);
            await WriteAsync(bookFile, "a longer original");
            openRead = _ => throw new IOException("synthetic read failure");

            var polled = await PollAsync(download, BookItem());

            Assert.Equal(recorded, polled.GetMetadataString(FingerprintsKey));
            await AssertBlockedAsync(polled);
        }

        [Fact]
        public async Task Poll_ReadFailsAfterTheListedNamesChange_ForgetsTheEarlierFingerprint()
        {
            var download = await PollAsync(Torrent(), BookItem());
            Assert.NotNull(download.GetMetadataString(FingerprintsKey));
            var second = await WriteAsync(Path.Join(contentDir, "part2.m4b"), "original");
            openRead = _ => throw new IOException("synthetic read failure");

            var polled = await PollAsync(download, PolledItem(contentDir, bookFile, second));

            Assert.Null(polled.GetMetadataString(FingerprintsKey));
        }

        [Fact]
        public async Task Poll_FileChangesWhileItIsRead_FingerprintsNothing()
        {
            var open = openRead;
            openRead = path =>
            {
                var stream = open(path);
                File.SetLastWriteTimeUtc(path, RecordedTime.AddMinutes(1));
                return stream;
            };

            var polled = await PollAsync(Torrent(), BookItem());

            Assert.Equal(1, reads);
            Assert.Null(polled.GetMetadataString(FingerprintsKey));
        }

        [Fact]
        public async Task Poll_Canceled_PropagatesTheCancellation()
        {
            using var cancellation = new CancellationTokenSource();
            var open = openRead;
            openRead = path =>
            {
                cancellation.Cancel();
                return open(path);
            };
            adapter.QueueItemsMock = [BookItem()];

            await Assert.ThrowsAnyAsync<OperationCanceledException>(
                () => gateway.FetchDownloadsAsync(client, [Torrent()], cancellation.Token));
        }

        private async Task AssertBlockedAsync(Download download)
        {
            var item = await GetRemovedItemAsync(download);

            Assert.Empty(item.SourceFiles!);
            Assert.Null(item.ContentPath);
        }

        private async Task<Download> PollAsync(Download download, QueueItem item)
        {
            adapter.QueueItemsMock = [item];
            return (await gateway.FetchDownloadsAsync(client, [download])).Single();
        }

        // The client no longer lists the torrent, so it reports neither files nor a content path.
        private Task<QueueItem> GetRemovedItemAsync(Download download, CancellationToken ct = default)
        {
            adapter.QueueItemMock = new QueueItem { SourceFiles = [] };
            return gateway.GetQueueItemAsync(client, download, new QueueItem(), ct);
        }

        // A single-file torrent's content path is the file, which its client may not list at all.
        private QueueItem BookItem(bool isFolder = true, string status = "completed") =>
            isFolder ? PolledItemWithStatus(status, contentDir, bookFile) : PolledItemWithStatus(status, bookFile);

        private QueueItem PolledItem(string contentPath, params string[] listedFiles) =>
            PolledItemWithStatus("completed", contentPath, listedFiles);

        private QueueItem PolledItemWithStatus(string status, string contentPath, params string[] listedFiles)
        {
            var builder = new QueueItemBuilder()
                .WithId(TorrentHash)
                .WithRemotePath(saveDir)
                .WithContentPath(contentPath)
                .WithStatus(status);
            foreach (var file in listedFiles)
            {
                builder.WithSourceFile(file);
            }

            return builder.Build();
        }

        private static Download Torrent(DownloadStatus status = DownloadStatus.Downloading) => new DownloadBuilder()
            .WithExternalId(TorrentHash)
            .WithTorrentHash(TorrentHash)
            .WithStatus(status)
            .Build();

        private static Task<string> WriteAsync(string path, string content) =>
            WriteAsync(path, System.Text.Encoding.UTF8.GetBytes(content));

        // Every write leaves the same time behind, so a test that does not change it on purpose
        // cannot pass because of it.
        private static async Task<string> WriteAsync(string path, byte[] content)
        {
            await File.WriteAllBytesAsync(path, content);
            File.SetLastWriteTimeUtc(path, RecordedTime);
            return path;
        }

        private sealed class CountingStream(Stream inner) : Stream
        {
            public long BytesRead { get; private set; }
            public override bool CanRead => true;
            public override bool CanSeek => true;
            public override bool CanWrite => false;
            public override long Length => inner.Length;
            public override long Position { get => inner.Position; set => inner.Position = value; }
            public override long Seek(long offset, SeekOrigin origin) => inner.Seek(offset, origin);
            public override void Flush() => inner.Flush();
            public override void SetLength(long value) => throw new NotSupportedException();
            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

            public override int Read(byte[] buffer, int offset, int count)
            {
                var read = inner.Read(buffer, offset, count);
                BytesRead += read;
                return read;
            }

            public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
            {
                var read = await inner.ReadAsync(buffer, cancellationToken);
                BytesRead += read;
                return read;
            }

            protected override void Dispose(bool disposing)
            {
                if (disposing)
                {
                    inner.Dispose();
                }

                base.Dispose(disposing);
            }
        }
    }
}
