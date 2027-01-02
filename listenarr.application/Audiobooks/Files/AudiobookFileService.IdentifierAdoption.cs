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
using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Audiobooks.Files
{
    public partial class AudiobookFileService
    {
        // The snapshot includes previously registered files. Only the current publication
        // has been verified for reading. Never reopen other files by stored path.
        internal static bool ApplyEmbeddedIdentifiers(Audiobook audiobook, AudioMetadata meta)
        {
            if (audiobook.Files is { Count: > 0 })
            {
                return false;
            }

            var existing = AudiobookIdentifierMapper.GetEffectiveIdentifiers(audiobook);
            // A conflicting tag makes the other identifier on that file suspect too.
            if (existing.Any(i => i.Type == AudiobookExternalIdentifierType.Asin)
                && !string.IsNullOrWhiteSpace(meta.Asin)
                && !existing.Any(i => i.Type == AudiobookExternalIdentifierType.Asin
                    && string.Equals(i.ValueNormalized, meta.Asin.Trim(), StringComparison.OrdinalIgnoreCase)))
            {
                return false;
            }

            if (existing.Any(i => i.Type == AudiobookExternalIdentifierType.Isbn)
                && AudiobookIdentifierNormalizer.TryNormalize(
                    AudiobookExternalIdentifierType.Isbn, meta.Isbn, out var taggedIsbn, out _)
                && !existing.Any(i => i.Type == AudiobookExternalIdentifierType.Isbn
                    && i.ValueNormalized == taggedIsbn))
            {
                return false;
            }

            var changed = false;
            if (string.IsNullOrWhiteSpace(audiobook.Asin)
                && !existing.Any(i => i.Type == AudiobookExternalIdentifierType.Asin)
                && meta.Asin?.Trim() is { Length: 10 } asin && asin.All(char.IsAsciiLetterOrDigit))
            {
                audiobook.Asin = asin.ToUpperInvariant();
                changed = true;
            }

            if (audiobook.Isbn is not { Count: > 0 }
                && !existing.Any(i => i.Type == AudiobookExternalIdentifierType.Isbn)
                && AudiobookIdentifierNormalizer.TryNormalize(
                    AudiobookExternalIdentifierType.Isbn, meta.Isbn, out var isbn, out _))
            {
                audiobook.Isbn = [isbn];
                changed = true;
            }

            return changed;
        }

        private async Task TryAdoptFileIdentifiersAsync(
            Audiobook audiobook,
            AudioMetadata? meta,
            string filePath,
            StrongBox<bool> adoptedIdentifierSignal,
            CancellationToken cancellationToken)
        {
            try
            {
                var hadAsin = !string.IsNullOrWhiteSpace(audiobook.Asin);
                if (meta == null || !ApplyEmbeddedIdentifiers(audiobook, meta)
                    || !await audiobookRepository.UpdateAsync(audiobook))
                {
                    return;
                }

                adoptedIdentifierSignal.Value = !hadAsin && !string.IsNullOrWhiteSpace(audiobook.Asin);
                await historyRepository.AddAsync(new History
                {
                    AudiobookId = audiobook.Id,
                    AudiobookTitle = audiobook.Title ?? "Unknown",
                    EventType = "Identifier Added",
                    Message = "Identifier read from embedded file tags during scan",
                    Source = "Scan",
                    Data = JsonSerializer.Serialize(new { audiobook.Asin, Isbn = audiobook.Isbn, FilePath = filePath }),
                    Timestamp = DateTime.UtcNow
                });
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogWarning(ex, "Failed to persist adopted file identifiers for audiobook {AudiobookId}", audiobook.Id);
            }
        }

        private async Task RefreshMetadataAfterAdoptionAsync(int audiobookId, CancellationToken cancellationToken)
        {
            try
            {
                var refreshed = await audiobookRepository.GetByIdSnapshotAsync(audiobookId, cancellationToken);
                if (refreshed == null || string.IsNullOrWhiteSpace(refreshed.Asin))
                {
                    return;
                }

                await metadataRefreshService.TryPopulateMissingMetadataAsync(
                    refreshed,
                    cancellationToken: cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogWarning(ex, "Auto metadata refresh after identifier adoption failed for audiobook {AudiobookId}", audiobookId);
            }
        }
    }
}
