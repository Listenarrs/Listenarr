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
namespace Listenarr.Application.Common.Contracts;

/// <summary>What a file held when it was sampled.</summary>
public sealed record FileContentSample(long Length, DateTime LastWriteTimeUtc, string Digest);

/// <summary>Identifies what a file holds without reading all of a large one.</summary>
public interface IFileContentSampler
{
    /// <summary>
    /// Digests the file's length and samples of its bytes. A change that keeps the length and the
    /// write time and misses every sample is not detected; a small file is digested whole.
    /// </summary>
    /// <returns>
    /// Null when the file changed while it was read, or is a link: a link's length and write time
    /// are its own, so they would not show that the file it points to was replaced.
    /// </returns>
    Task<FileContentSample?> SampleAsync(string path, CancellationToken cancellationToken = default);
}
