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
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Downloads.Common
{
    /// <summary>
    /// What a poll saw of each recorded file while the client still listed the torrent, so a
    /// different file that later takes its name is not mistaken for the torrent's own.
    /// </summary>
    internal static class TorrentContentFingerprint
    {
        // Some filesystems keep write times to two seconds, so a remount may round a recorded time.
        private static readonly TimeSpan WriteTimeTolerance = TimeSpan.FromSeconds(2);

        private sealed record FileFingerprint(string Name, long Length, DateTime LastWriteTimeUtc, string Digest);

        /// <summary>
        /// Fingerprints the torrent's files, reading only those whose length or write time differs
        /// from the record. A poll that cannot read them all, or sees one change, keeps the
        /// earlier record, which still describes only files the client listed.
        /// </summary>
        public static async Task RecordAsync(
            Download download,
            IReadOnlyCollection<RecordedTorrentFile> files,
            IFileSystem fileSystem,
            IFileContentSampler sampler,
            ILogger logger,
            CancellationToken ct)
        {
            var known = Read(download);
            if (known == null || !HasSameNames(known, files))
            {
                Forget(download);
                known = [];
            }

            try
            {
                var fingerprints = new List<FileFingerprint>(files.Count);
                foreach (var file in files)
                {
                    var (length, lastWriteTimeUtc) = Stat(file.Path, fileSystem);
                    var unchanged = known.GetValueOrDefault(file.Name) is { } earlier
                        && earlier.Length == length && earlier.LastWriteTimeUtc == lastWriteTimeUtc
                        ? earlier
                        : null;
                    var fingerprint = unchanged ?? await TakeAsync(file, sampler, ct);
                    if (fingerprint == null)
                    {
                        return;
                    }

                    fingerprints.Add(fingerprint);
                }

                download.SetMetadata(Download.ClientContentFingerprintsMetadataKey, JsonSerializer.Serialize(fingerprints));
            }
            catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException))
            {
                logger.LogDebug(
                    "The files of download {DownloadId} could not be fingerprinted in this poll. Failure={Failure}",
                    download.Id,
                    ExceptionLogDiagnostics.Describe(exception));
            }
        }

        public static void Forget(Download download) =>
            download.Metadata.Remove(Download.ClientContentFingerprintsMetadataKey);

        /// <summary>
        /// Whether the files are exactly the fingerprinted ones and each still matches. Without a
        /// fingerprint, or when a file cannot be read, they are not confirmed.
        /// </summary>
        public static async Task<bool> MatchesAsync(
            Download download,
            IReadOnlyCollection<RecordedTorrentFile> files,
            IFileSystem fileSystem,
            IFileContentSampler sampler,
            ILogger logger,
            CancellationToken ct)
        {
            if (Read(download) is not { } known || !HasSameNames(known, files))
            {
                return false;
            }

            try
            {
                foreach (var file in files)
                {
                    var recorded = known[file.Name];
                    var (length, lastWriteTimeUtc) = Stat(file.Path, fileSystem);
                    if (length != recorded.Length
                        || (lastWriteTimeUtc - recorded.LastWriteTimeUtc).Duration() > WriteTimeTolerance)
                    {
                        return false;
                    }

                    var current = await sampler.SampleAsync(file.Path, ct);
                    if (current == null || !string.Equals(current.Digest, recorded.Digest, StringComparison.Ordinal))
                    {
                        return false;
                    }
                }

                return true;
            }
            catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException))
            {
                logger.LogWarning(
                    "The recorded files of download {DownloadId} could not be read to confirm them. Failure={Failure}",
                    download.Id,
                    ExceptionLogDiagnostics.Describe(exception));
                return false;
            }
        }

        private static async Task<FileFingerprint?> TakeAsync(RecordedTorrentFile file, IFileContentSampler sampler, CancellationToken ct) =>
            await sampler.SampleAsync(file.Path, ct) is { } sample
                ? new FileFingerprint(file.Name, sample.Length, sample.LastWriteTimeUtc, sample.Digest)
                : null;

        private static (long Length, DateTime LastWriteTimeUtc) Stat(string path, IFileSystem fileSystem) =>
            (fileSystem.GetFileLength(path), fileSystem.GetLastWriteTimeUtc(path));

        private static bool HasSameNames(
            Dictionary<string, FileFingerprint> known,
            IReadOnlyCollection<RecordedTorrentFile> files) =>
            known.Keys.ToHashSet(StringComparer.Ordinal).SetEquals(files.Select(file => file.Name));

        private static Dictionary<string, FileFingerprint>? Read(Download download)
        {
            var json = download.GetMetadataString(Download.ClientContentFingerprintsMetadataKey);
            if (string.IsNullOrWhiteSpace(json))
            {
                return null;
            }

            try
            {
                var known = new Dictionary<string, FileFingerprint>(StringComparer.Ordinal);
                foreach (var fingerprint in JsonSerializer.Deserialize<List<FileFingerprint?>>(json) ?? [])
                {
                    if (fingerprint?.Name == null || !known.TryAdd(fingerprint.Name, fingerprint))
                    {
                        return null;
                    }
                }

                return known;
            }
            catch (JsonException)
            {
                return null;
            }
        }
    }

    /// <summary>A file of a torrent: its name in the record and where it is on disk.</summary>
    internal sealed record RecordedTorrentFile(string Name, string Path);
}
