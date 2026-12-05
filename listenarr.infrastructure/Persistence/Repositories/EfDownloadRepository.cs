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
using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Persistence.Repositories
{
    public class EfDownloadRepository : IDownloadRepository
    {
        private readonly IDbContextFactory<ListenArrDbContext> _dbFactory;
        private readonly ILogger<EfDownloadRepository> _logger;

        public EfDownloadRepository(IDbContextFactory<ListenArrDbContext> dbFactory, ILogger<EfDownloadRepository> logger)
        {
            _dbFactory = dbFactory ?? throw new ArgumentNullException(nameof(dbFactory));
            _logger = logger ?? throw new ArgumentNullException(nameof(logger));
        }

        public async Task<Download> AddAsync(Download download)
        {
            ApplyActiveDeduplicationKey(download);
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            ctx.Downloads.Add(download);
            await ctx.SaveChangesAsync();
            return download;
        }

        /// <remarks>Joins an ambient <see cref="EfRepositoryTransaction"/>.</remarks>
        public async Task<Download?> FindAsync(string id)
        {
            await using var lease = await AmbientDbContext.LeaseAsync(_dbFactory);
            return await lease.Context.Downloads.FindAsync(id);
        }

        public async Task UpdateAsync(Download download)
        {
            ApplyActiveDeduplicationKey(download);
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            await using var transaction = ctx.Database.IsRelational()
                ? await ctx.Database.BeginTransactionAsync() : null;
            var current = await ctx.Downloads.AsNoTracking().SingleOrDefaultAsync(d => d.Id == download.Id);
            PreserveImportSourceRetention(current, download);
            ctx.Downloads.Update(download);
            await ctx.SaveChangesAsync();
            if (transaction != null) await transaction.CommitAsync();
        }

        public async Task<bool> TryUpdateFromClientPollAsync(Download expected, Download updated, CancellationToken ct = default)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync(ct);
            await using var transaction = ctx.Database.IsRelational()
                ? await ctx.Database.BeginTransactionAsync(ct) : null;
            var current = await ctx.Downloads.AsNoTracking().SingleOrDefaultAsync(download => download.Id == expected.Id, ct);
            if (!MatchesClientPollState(current, expected))
            {
                return false;
            }

            PreserveImportSourceRetention(current, updated);
            ApplyActiveDeduplicationKey(updated);
            ctx.Downloads.Update(updated);
            await ctx.SaveChangesAsync(ct);
            if (transaction != null) await transaction.CommitAsync(ct);
            return true;
        }

        private static void PreserveImportSourceRetention(Download? current, Download updated)
        {
            if (current != null && bool.TryParse(current.GetMetadataString(
                    Download.ImportSourceRetentionRequiredMetadataKey), out var retainSource) && retainSource)
            {
                // Retention is monotonic for this download and must survive later saves.
                updated.SetMetadata(Download.ImportSourceRetentionRequiredMetadataKey, true);
            }
        }

        public async Task UpdateMetadataAsync(string id, string key, object? value)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            await using var transaction = ctx.Database.IsRelational()
                ? await ctx.Database.BeginTransactionAsync() : null;
            var d = await ctx.Downloads.FindAsync(id);
            if (d == null) return;
            if (key == Download.ImportSourceRetentionRequiredMetadataKey
                && bool.TryParse(d.GetMetadataString(key), out var retained) && retained)
            {
                return;
            }
            if (d.Metadata == null) d.Metadata = new Dictionary<string, object>();
            d.Metadata[key] = value ?? string.Empty;
            ctx.Downloads.Update(d);
            await ctx.SaveChangesAsync();
            if (transaction != null) await transaction.CommitAsync();
        }

        /// <remarks>Joins an ambient <see cref="EfRepositoryTransaction"/>.</remarks>
        public async Task<bool> TryUnblockImportAsync(string id, CancellationToken ct = default)
        {
            await using var lease = await AmbientDbContext.LeaseAsync(_dbFactory, ct);
            try
            {
                var affected = await lease.Context.Downloads
                    .Where(d => d.Id == id && d.Status == DownloadStatus.ImportBlocked)
                    .ExecuteUpdateAsync(updates => updates
                        .SetProperty(d => d.Status, DownloadStatus.ImportPending)
                        .SetProperty(d => d.ImportBlockReason, (string?)null)
                        .SetProperty(d => d.ImportBlockMessages, (List<string>?)null)
                        .SetProperty(d => d.ImportAttempts, 0)
                        .SetProperty(d => d.ActiveAudiobookDeduplicationKey, d => d.AudiobookId), ct);
                return affected == 1;
            }
            catch (DbException ex) when (ex.Message.Contains("UNIQUE", StringComparison.OrdinalIgnoreCase))
            {
                // Another active download already holds this audiobook; set-based updates bypass the
                // SaveChanges translation, so the provider exception is matched the same way.
                return false;
            }
        }

        public async Task<IReadOnlyDictionary<string, object>?> FillMissingClientIdentifiersAsync(
            string id,
            string clientItemId,
            bool isTorrentClient,
            CancellationToken ct = default)
        {
            if (string.IsNullOrWhiteSpace(clientItemId))
            {
                return null;
            }

            await using var ctx = await _dbFactory.CreateDbContextAsync(ct);
            await using var transaction = ctx.Database.IsRelational()
                ? await ctx.Database.BeginTransactionAsync(ct) : null;

            // Read current database state inside the transaction rather than trusting a snapshot
            // captured before the download client was queried: a grab may have recorded the real
            // identifier in the meantime.
            var d = await ctx.Downloads.FindAsync([id], ct);
            if (d == null)
            {
                return null;
            }

            d.Metadata ??= new Dictionary<string, object>();
            var hasClientDownloadId = TryGetMetadataString(d.Metadata, "ClientDownloadId", out var existingClientDownloadId);
            var hasTorrentHash = TryGetMetadataString(d.Metadata, "TorrentHash", out var existingTorrentHash);

            // A stored identifier that differs from this queue item means the download already
            // knows its real client item (often recorded by the grab, possibly concurrently). Leave
            // both alone so a later removal can't act on an unrelated same-title item (#1055).
            var clientDownloadIdConflicts = hasClientDownloadId
                && !string.Equals(existingClientDownloadId, clientItemId, StringComparison.OrdinalIgnoreCase);
            var torrentHashConflicts = isTorrentClient && hasTorrentHash
                && !string.Equals(existingTorrentHash, clientItemId, StringComparison.OrdinalIgnoreCase);
            if (clientDownloadIdConflicts || torrentHashConflicts)
            {
                return d.Metadata;
            }

            var changed = false;
            if (!hasClientDownloadId)
            {
                d.Metadata["ClientDownloadId"] = clientItemId;
                changed = true;
            }

            if (isTorrentClient && !hasTorrentHash)
            {
                d.Metadata["TorrentHash"] = clientItemId;
                changed = true;
            }

            if (changed)
            {
                ctx.Downloads.Update(d);
                await ctx.SaveChangesAsync(ct);
            }

            if (transaction != null)
            {
                await transaction.CommitAsync(ct);
            }

            return d.Metadata;
        }

        public async Task RemoveAsync(string id)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            var d = await ctx.Downloads.FindAsync(id);
            if (d == null) return;
            ctx.Downloads.Remove(d);
            await ctx.SaveChangesAsync();
        }

        public async Task<bool> TryRemoveUnchangedOrphanAsync(Download expected, CancellationToken ct = default)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync(ct);
            // Keep the comparison and delete in the same SQLite write transaction.
            // A queue refresh or import can claim the record while the client is polled.
            await using var transaction = ctx.Database.IsRelational()
                ? await ctx.Database.BeginTransactionAsync(ct) : null;
            var current = await ctx.Downloads.FindAsync([expected.Id], ct);
            if (current == null || !MatchesClientPollState(current, expected))
            {
                return false;
            }

            ctx.Downloads.Remove(current);
            await ctx.SaveChangesAsync(ct);
            if (transaction != null) await transaction.CommitAsync(ct);
            return true;
        }

        private static bool MatchesClientPollState(Download? current, Download expected) =>
            current != null && current.Status == expected.Status && current.StartedAt == expected.StartedAt &&
            string.Equals(current.DownloadClientId, expected.DownloadClientId, StringComparison.OrdinalIgnoreCase) &&
            string.Equals(current.DownloadPath, expected.DownloadPath, StringComparison.Ordinal) &&
            string.Equals(current.FinalPath, expected.FinalPath, StringComparison.Ordinal) &&
            HasSameClientIdentifier(current, expected, "ClientDownloadId") &&
            HasSameClientIdentifier(current, expected, "TorrentHash");

        private static bool HasSameClientIdentifier(Download current, Download expected, string key)
        {
            TryGetMetadataString(current.Metadata, key, out var currentId);
            TryGetMetadataString(expected.Metadata, key, out var expectedId);
            return string.Equals(currentId, expectedId, StringComparison.OrdinalIgnoreCase);
        }

        public async Task<List<Download>> GetAllAsync()
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads.AsNoTracking().ToListAsync();
        }

        public async Task<List<Download>> GetQueueDisplayCandidatesAsync()
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            var ddl = await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.DownloadClientId == DirectDownloadMetadataKeys.ClientId && d.Status != DownloadStatus.Moved)
                .ToListAsync();
            var nonDdl = await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.DownloadClientId != DirectDownloadMetadataKeys.ClientId)
                .Where(d => d.Status != DownloadStatus.Moved && d.Status != DownloadStatus.Failed)
                .Where(d => d.Status != DownloadStatus.Completed || string.IsNullOrEmpty(d.FinalPath))
                .ToListAsync();
            return ddl.Concat(nonDdl).ToList();
        }

        public async Task<List<Download>> GetQueueMatchingCandidatesAsync()
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.DownloadClientId != DirectDownloadMetadataKeys.ClientId && d.Status != DownloadStatus.Failed)
                .ToListAsync();
        }

        public async Task<List<string>> GetKnownClientItemIdsAsync()
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            var metadataEntries = await ctx.Downloads
                .AsNoTracking()
                .Select(d => d.Metadata)
                .ToListAsync();

            var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var metadata in metadataEntries)
            {
                if (metadata == null) continue;
                if (TryGetMetadataString(metadata, "ClientDownloadId", out var clientDownloadId))
                    ids.Add(clientDownloadId);
                if (TryGetMetadataString(metadata, "TorrentHash", out var torrentHash))
                    ids.Add(torrentHash);
            }

            return ids.ToList();
        }

        public async Task<List<Download>> GetByClientAsync(string clientId)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.DownloadClientId == clientId)
                .ToListAsync();
        }

        public async Task<Download?> GetByIdAsync(string id)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            try
            {
                return await ctx.Downloads
                    .AsNoTracking()
                    .FirstAsync(d => d.Id == id);
            }
            catch (InvalidOperationException)
            {
                _logger.LogError($"Trying to get download {id} but no download has that ID");
                return null;
            }
        }

        public async Task<List<Download>> GetByIdsAsync(IEnumerable<string> ids)
        {
            var idSet = ids?.ToList() ?? new List<string>();
            if (!idSet.Any()) return new List<Download>();
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .Where(d => idSet.Contains(d.Id))
                .ToListAsync();
        }

        public async Task<List<Download>> GetByAudiobookIdAsync(int audiobookId, System.Threading.CancellationToken ct = default)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.AudiobookId == audiobookId)
                .ToListAsync(ct);
        }

        public async Task<List<Download>> GetCompletionCandidatesAsync(int limit)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.Status == DownloadStatus.Completed
                         || d.Status == DownloadStatus.ImportPending
                         || d.Status == DownloadStatus.Processing)
                .OrderByDescending(d => d.CompletedAt)
                .Take(limit)
                .ToListAsync();
        }

        public async Task<List<Download>> GetActiveAsync()
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.Status == DownloadStatus.Queued
                         || d.Status == DownloadStatus.Downloading
                         || d.Status == DownloadStatus.Paused
                         || d.Status == DownloadStatus.Processing
                         || d.Status == DownloadStatus.Completed
                         || d.Status == DownloadStatus.ImportPending
                         || d.Status == DownloadStatus.Moved)
                .ToListAsync();
        }

        public async Task<List<Download>> GetRecentAsync(int count)
        {
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .OrderByDescending(d => d.StartedAt)
                .Take(count)
                .ToListAsync();
        }

        public async Task<List<int>> GetActiveAudiobookIdsAsync(IEnumerable<DownloadStatus> statuses)
        {
            var statusList = statuses.ToList();
            await using var ctx = await _dbFactory.CreateDbContextAsync();
            return await ctx.Downloads
                .AsNoTracking()
                .Where(d => d.AudiobookId.HasValue && statusList.Contains(d.Status))
                .Select(d => d.AudiobookId!.Value)
                .Distinct()
                .ToListAsync();
        }

        private static bool TryGetMetadataString(Dictionary<string, object>? metadata, string key, out string value)
        {
            value = string.Empty;
            if (metadata == null || !metadata.TryGetValue(key, out var raw) || raw == null)
                return false;
            value = raw.ToString() ?? string.Empty;
            return !string.IsNullOrWhiteSpace(value);
        }

        private static void ApplyActiveDeduplicationKey(Download download)
        {
            download.ActiveAudiobookDeduplicationKey =
                download.AudiobookId.HasValue && IsActive(download.Status)
                    ? download.AudiobookId
                    : null;
        }

        private static bool IsActive(DownloadStatus status) =>
            status is DownloadStatus.Queued
                or DownloadStatus.Downloading
                or DownloadStatus.Paused
                or DownloadStatus.Completed
                or DownloadStatus.Processing
                or DownloadStatus.Ready
                or DownloadStatus.ImportPending;
    }
}
