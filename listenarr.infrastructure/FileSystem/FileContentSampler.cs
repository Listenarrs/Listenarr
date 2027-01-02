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
using System.Buffers.Binary;
using System.Security.Cryptography;

namespace Listenarr.Infrastructure.FileSystem;

/// <remarks>
/// Five samples and not the whole file, because a monitor poll takes them and audiobooks are large
/// files that are often on network storage. A file of at most <see cref="SampleCount"/> times
/// <see cref="SampleSize"/> bytes is digested whole.
/// </remarks>
public sealed class FileContentSampler(IFileSystem fileSystem) : IFileContentSampler
{
    private const int SampleSize = 64 * 1024;
    private const int SampleCount = 5;

    public async Task<FileContentSample?> SampleAsync(string path, CancellationToken cancellationToken = default)
    {
        if (fileSystem.IsReparsePoint(path))
        {
            return null;
        }

        var before = Stat(path);
        var digest = await DigestAsync(path, before.Length, cancellationToken);
        return Stat(path) == before
            ? new FileContentSample(before.Length, before.LastWriteTimeUtc, digest)
            : null;
    }

    private (long Length, DateTime LastWriteTimeUtc) Stat(string path) =>
        (fileSystem.GetFileLength(path), fileSystem.GetLastWriteTimeUtc(path));

    private async Task<string> DigestAsync(string path, long length, CancellationToken cancellationToken)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[SampleSize];
        BinaryPrimitives.WriteInt64LittleEndian(buffer, length);
        hash.AppendData(buffer, 0, sizeof(long));

        await using var stream = fileSystem.OpenSharedRead(path);
        foreach (var offset in GetSampleOffsets(length))
        {
            var count = (int)Math.Min(SampleSize, length - offset);
            stream.Position = offset;
            await stream.ReadExactlyAsync(buffer.AsMemory(0, count), cancellationToken);
            hash.AppendData(buffer, 0, count);
        }

        return Convert.ToHexString(hash.GetHashAndReset());
    }

    private static IEnumerable<long> GetSampleOffsets(long length)
    {
        if (length > SampleCount * SampleSize)
        {
            return [0, length / 4, length / 2, length / 4 * 3, length - SampleSize];
        }

        return Enumerable.Range(0, SampleCount)
            .Select(index => (long)index * SampleSize)
            .Where(offset => offset < length);
    }
}
