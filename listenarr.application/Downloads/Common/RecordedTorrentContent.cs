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
using Listenarr.Domain.Common;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Downloads.Common
{
    /// <summary>
    /// The files a torrent's client listed under its content path, recorded while the client still
    /// lists the torrent, so the payload of a torrent it later removes can be recovered exactly.
    /// </summary>
    /// <remarks>
    /// A content path folder can also hold files the torrent never listed, so the folder alone
    /// does not say which files belong to the torrent. The names are kept relative to the recorded
    /// content path and are replaced whenever that path is. Whether the poll saw a file or a folder
    /// at the content path is kept beside them, because a client that lists no files records a
    /// folder exactly as it records a single file. Once the client reports the torrent complete, a
    /// fingerprint of each file is kept too, because a name says nothing about what the file holds.
    /// </remarks>
    internal static class RecordedTorrentContent
    {
        internal const string FilesMetadataKey = "ClientContentFiles";
        internal const string PathKindMetadataKey = "ClientContentPathKind";
        internal const string FileKind = "File";
        internal const string DirectoryKind = "Directory";

        /// <summary>
        /// Records the files the client listed for the polled item and whether its content path is
        /// a file or a folder on disk, forgetting either when this poll cannot establish it. The
        /// files of a completed item that is not imported yet are fingerprinted as well.
        /// </summary>
        /// <remarks>
        /// An item is complete only while the client has its files. Its transferred bytes do not
        /// show that: they stay complete while the client rechecks the files or reports them
        /// missing, and a file fingerprinted then could be one that replaced the torrent's own.
        /// </remarks>
        public static async Task RecordAsync(
            Download download,
            QueueItem item,
            bool clientListedFiles,
            bool isComplete,
            IFileSystem fileSystem,
            IFileContentSampler sampler,
            ILogger logger,
            CancellationToken ct)
        {
            // The recorded content path changes only when the item reports one, and the list
            // belongs to that path.
            if (string.IsNullOrEmpty(item.ContentPath) || string.IsNullOrEmpty(download.GetMetadataString("TorrentHash")))
            {
                return;
            }

            var names = clientListedFiles && item.SourceFiles is { } sourceFiles
                ? GetRelativeNames(item.ContentPath, sourceFiles)
                : null;
            if (names is { Count: > 0 })
            {
                download.SetMetadata(FilesMetadataKey, JsonSerializer.Serialize(names));
            }
            else
            {
                download.Metadata.Remove(FilesMetadataKey);
            }

            // Observed while the client still lists the torrent, so the path is its own payload.
            var kind = fileSystem.FileExists(item.ContentPath) ? FileKind
                : fileSystem.DirectoryExists(item.ContentPath) ? DirectoryKind
                : null;
            if (kind != null)
            {
                download.SetMetadata(PathKindMetadataKey, kind);
            }
            else
            {
                download.Metadata.Remove(PathKindMetadataKey);
            }

            // Recovery never uses a path that contains the save folder, so its files are not read.
            if (!isComplete || download.Status == DownloadStatus.Moved
                || ContainsSaveFolder(item.ContentPath, download.DownloadPath))
            {
                return;
            }

            if (LocateFiles(download, item.ContentPath) is { } files)
            {
                await TorrentContentFingerprint.RecordAsync(download, files, fileSystem, sampler, logger, ct);
            }
            else
            {
                TorrentContentFingerprint.Forget(download);
            }
        }

        /// <summary>
        /// Returns the recorded files under the content path, or null unless every recorded name
        /// stays inside it and its file still exists and matches its fingerprint. A torrent
        /// recorded before fingerprints were kept stays blocked, because nothing tells its files
        /// from others that took their names.
        /// </summary>
        public static async Task<List<string>?> ResolveFilesAsync(
            Download download,
            string contentPath,
            IFileSystem fileSystem,
            IFileContentSampler sampler,
            ILogger logger,
            CancellationToken ct)
        {
            var files = LocateFiles(download, contentPath);
            return files != null
                && files.TrueForAll(file => fileSystem.FileExists(file.Path))
                && await TorrentContentFingerprint.MatchesAsync(download, files, fileSystem, sampler, logger, ct)
                ? [.. files.Select(file => file.Path)]
                : null;
        }

        // Null unless every recorded name stays inside the content path. A torrent recorded
        // without a list is the single file at its content path only when the poll saw a file
        // there; a folder, or a record from before the kind was kept, identifies no file, so a
        // file that replaced the recorded folder is not mistaken for the torrent.
        private static List<RecordedTorrentFile>? LocateFiles(Download download, string contentPath)
        {
            var names = ReadNames(download);
            if (names is not { Count: > 0 })
            {
                var polledAsFile = string.Equals(download.GetMetadataString(PathKindMetadataKey), FileKind, StringComparison.Ordinal);
                return polledAsFile ? [new RecordedTorrentFile(Path.GetFileName(contentPath), contentPath)] : null;
            }

            var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(contentPath));
            var files = new List<RecordedTorrentFile>(names.Count);
            foreach (var name in names)
            {
                if (string.IsNullOrEmpty(name) || Path.IsPathRooted(name)
                    || FileUtils.ContainsParentDirectorySegment(name, '/', '\\'))
                {
                    return null;
                }

                var file = Path.GetFullPath(Path.Join(root, name));
                if (!IsUnder(file, root))
                {
                    return null;
                }

                files.Add(new RecordedTorrentFile(name, file));
            }

            return files;
        }

        // A multi-file torrent without a common root reports its save folder as its content
        // path, which also holds other torrents' files, so such a path identifies no payload.
        public static bool ContainsSaveFolder(string contentPath, string? saveFolder)
        {
            if (string.IsNullOrWhiteSpace(saveFolder))
            {
                return false;
            }

            var content = Path.TrimEndingDirectorySeparator(Path.GetFullPath(contentPath));
            var save = Path.TrimEndingDirectorySeparator(Path.GetFullPath(saveFolder));
            return string.Equals(content, save, StringComparison.OrdinalIgnoreCase)
                || save.StartsWith(content + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        }

        // Null when any listed file lies outside the content path, as it does for a single-file
        // torrent whose content path is the file itself.
        private static List<string>? GetRelativeNames(string contentPath, IEnumerable<string> sourceFiles)
        {
            var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(contentPath));
            var names = new List<string>();
            foreach (var sourceFile in sourceFiles)
            {
                var file = Path.GetFullPath(sourceFile);
                if (!IsUnder(file, root))
                {
                    return null;
                }

                names.Add(Path.GetRelativePath(root, file));
            }

            return names;
        }

        private static List<string>? ReadNames(Download download)
        {
            var json = download.GetMetadataString(FilesMetadataKey);
            if (string.IsNullOrWhiteSpace(json))
            {
                return null;
            }

            try
            {
                return JsonSerializer.Deserialize<List<string>>(json);
            }
            catch (JsonException)
            {
                return null;
            }
        }

        private static bool IsUnder(string file, string root)
            => file.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }
}
