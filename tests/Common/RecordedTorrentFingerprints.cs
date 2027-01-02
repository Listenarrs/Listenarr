using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Common
{
    /// <summary>
    /// Gives a download whose record is written by hand the fingerprint a poll would have kept for
    /// it, so a test of another recovery guard is not blocked by a missing fingerprint instead.
    /// </summary>
    internal static class RecordedTorrentFingerprints
    {
        public static async Task AddAsync(Download download, params (string Name, string Path)[] files)
        {
            var disk = new LocalFileSystem();
            await TorrentContentFingerprint.RecordAsync(
                download,
                [.. files.Select(file => new RecordedTorrentFile(file.Name, file.Path))],
                disk,
                new FileContentSampler(disk),
                NullLogger.Instance,
                CancellationToken.None);
            Assert.NotNull(download.GetMetadataString(Download.ClientContentFingerprintsMetadataKey));
        }
    }
}
