/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Text.Json;
using Listenarr.Application.Common.Exceptions;
using Listenarr.Domain.Common;
using static Listenarr.Infrastructure.FileSystem.PinnedDirectoryCreation;
using Listenarr.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Infrastructure.Downloads.Import
{
    public sealed class ImportFinalizationService(
        IDbContextFactory<ListenArrDbContext> dbFactory,
        INotificationService notificationService,
        IAudiobookFilePathIdentityResolver identities) : IImportFinalizationService
    {
        // Called under the library and book mutation locks. The replacement
        // intent and the import checkpoint must never commit independently.
        private const string Pending = "PendingReleaseSwap";
        private sealed record Member(string Path, string Temporary, long Length, string Digest, string? Identity, string? Source = null);
        private sealed record Swap(int Book, string Root, Member[] Old, Member[] Incoming);

        private static PinnedDirectoryAnchor Parent(string path) =>
            OpenPinnedHierarchyNoFollow(Path.GetDirectoryName(path)!, createMissing: false);

        private static ApplicationConflictException Review(string reason) =>
            new("replacement_review", reason);

        private static void ValidatePath(string root, string path)
        {
            var relative = Path.GetRelativePath(root, path);
            if (!Path.IsPathFullyQualified(path) || !Path.IsPathFullyQualified(root) ||
                Path.IsPathRooted(relative) || relative.StartsWith("..", StringComparison.Ordinal) ||
                !FileUtils.IsAudioFile(path))
                throw Review("Replacement audio must be inside the audiobook directory.");
        }

        private static bool MatchesGeneration(PinnedFileEntry file, string expected)
        {
            if (file.MatchesObjectIdentity(expected)) return true;
            if (!OperatingSystem.IsWindows()) return false;

            // NTFS tunneling can restore a previous creation timestamp when a
            // destination name is reused on retry. Compare volume + 128-bit file
            // ID and still require the exact digest and length in VerifyAsync.
            var before = expected.Split(':');
            var after = file.GetObjectIdentity().Split(':');
            return before.Length == 5 && after.Length == 5 && before[0] == "windows" &&
                before.Take(4).SequenceEqual(after.Take(4), StringComparer.Ordinal);
        }

        private static async Task VerifyAsync(PinnedFileEntry file, Member member, CancellationToken ct)
        {
            if (!file.VisiblePathMatches() ||
                member.Identity != null && !MatchesGeneration(file, member.Identity) ||
                !await file.MatchesAsync(member.Length, member.Digest, ct))
                throw Review("A file changed during replacement. Manual recovery required.");
        }

        private static async Task<Member> StageAsync(UpgradeFile input, string temporary, CancellationToken ct)
        {
            using var source = Parent(input.Source);
            using var original = source.OpenExistingFile(Path.GetFileName(input.Source), false);
            using var parent = Parent(input.Destination);
            using var occupied = parent.TryOpenExistingFile(Path.GetFileName(input.Destination), false);
            if (occupied != null) throw Review("Replacement destination is occupied.");
            using var part = parent.CreateNewFile(temporary);
            try
            {
                await using (var read = original.OpenReadStream(131072, false))
                await using (var write = part.OpenWriteStream(131072, false))
                {
                    await read.CopyToAsync(write, ct);
                    write.Flush(true);
                }
                var member = new Member(input.Destination, temporary, input.Proof.Length, input.Proof.Sha256,
                    part.GetObjectIdentity(), input.Source);
                await VerifyAsync(part, member, ct);
                return member;
            }
            catch
            {
                if (part.VisiblePathMatches()) part.Delete();
                throw;
            }
        }

        private static async Task RenameAsync(Member m, bool toTemporary, CancellationToken ct)
        {
            using var parent = Parent(m.Path);
            var leaf = Path.GetFileName(m.Path);
            using var file = parent.OpenExistingFile(toTemporary ? leaf : m.Temporary, true);
            await VerifyAsync(file, m, ct);
            file.MoveTo(parent, toTemporary ? m.Temporary : leaf);
            await VerifyAsync(file, m, ct);
        }

        private static async Task RollbackAsync(Swap swap)
        {
            foreach (var member in swap.Incoming.Concat(swap.Old))
            {
                ValidatePath(swap.Root, member.Path);
                if (!member.Temporary.StartsWith(".listenarr-upgrade-", StringComparison.Ordinal) ||
                    Path.GetFileName(member.Temporary) != member.Temporary)
                    throw Review("Invalid recovery name.");
            }
            foreach (var original in swap.Old)
            {
                using var parent = Parent(original.Path);
                using var backup = parent.TryOpenExistingFile(original.Temporary, true);
                if (backup == null)
                {
                    using var visible = parent.OpenExistingFile(Path.GetFileName(original.Path), false);
                    await VerifyAsync(visible, original, CancellationToken.None);
                }
                else
                {
                    await VerifyAsync(backup, original, CancellationToken.None);
                    backup.MoveTo(parent, Path.GetFileName(original.Path));
                    await VerifyAsync(backup, original, CancellationToken.None);
                }
            }
            foreach (var next in swap.Incoming)
            {
                using var parent = Parent(next.Path);
                using var staged = parent.TryOpenExistingFile(next.Temporary, true);
                if (staged != null)
                {
                    await VerifyAsync(staged, next, CancellationToken.None);
                    staged.Delete();
                    continue;
                }
                using var published = parent.TryOpenExistingFile(Path.GetFileName(next.Path), true);
                if (published == null) continue;
                await VerifyAsync(published, next, CancellationToken.None);
                if (await SourceStillPresentAsync(next)) published.Delete();
                else published.MoveTo(parent, next.Temporary + ".rollback");
            }
        }

        private static async Task<bool> SourceStillPresentAsync(Member member)
        {
            if (member.Source == null) return false;
            try
            {
                using var parent = Parent(member.Source);
                using var source = parent.TryOpenExistingFile(Path.GetFileName(member.Source), false);
                return source != null && await source.MatchesAsync(member.Length, member.Digest, CancellationToken.None);
            }
            catch (Exception ex) when (ex is IOException or System.ComponentModel.Win32Exception or UnauthorizedAccessException)
            {
                return false;
            }
        }

        public async Task RecoverReplacementsAsync(CancellationToken ct)
        {
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            var jobs = await db.DownloadProcessingJobs.Where(j => j.Status != ProcessingJobStatus.Completed).ToListAsync(ct);
            foreach (var job in jobs)
            {
                if (!job.TryGetJobDataString(Pending, out var json)) continue;
                var swap = JsonSerializer.Deserialize<Swap>(json) ?? throw Review("Missing replacement intent.");
                var book = await db.Audiobooks.Include(b => b.Files).SingleAsync(b => b.Id == swap.Book, ct);
                if (book.BasePath != swap.Root || !book.Files!.Select(f => f.Path).Order(StringComparer.Ordinal)
                    .SequenceEqual(swap.Old.Select(m => m.Path).Order(StringComparer.Ordinal)))
                    throw Review("The library changed during replacement recovery.");
                await RollbackAsync(swap);
                job.JobData.Remove(Pending);
                await db.SaveChangesAsync(ct);
            }
        }

        public async Task ReplaceReleaseAsync(Audiobook book, DownloadProcessingJob job,
            IReadOnlyList<UpgradeFile> files, IReadOnlyList<UpgradeFile> originals, CancellationToken ct)
        {
            var root = book.BasePath!;
            var id = Guid.NewGuid().ToString("N");
            foreach (var f in originals.Concat(files)) ValidatePath(root, f.Destination);
            var old = originals.Select((f, i) => new Member(f.Source, $".listenarr-upgrade-{id}-{i}.bak",
                f.Proof.Length, f.Proof.Sha256, f.Proof.OperationLocalPhysicalObjectIdentity)).ToArray();
            var staged = new List<Member>();
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            var current = await db.DownloadProcessingJobs.SingleAsync(j => j.Id == job.Id, ct);
            if (current.Status != ProcessingJobStatus.Processing || current.HasCheckpoint("FilesImported") ||
                current.JobData.ContainsKey(Pending) ||
                !await db.Downloads.AnyAsync(d => d.Id == current.DownloadId && d.AudiobookId == book.Id &&
                    d.Status == DownloadStatus.ImportPending, ct))
                throw Review("Replacement no longer belongs to an active import.");
            var prepared = false;
            try
            {
                var required = files.Sum(f => f.Proof.Length);
                var volume = DriveInfo.GetDrives().Where(d => (Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar).StartsWith(
                    d.RootDirectory.FullName.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar,
                    StringComparison.Ordinal)).MaxBy(d => d.Name.Length);
                if (volume != null && volume.AvailableFreeSpace < required)
                    throw new IOException("Insufficient staging space.");
                foreach (var f in files)
                    staged.Add(await StageAsync(f, $".listenarr-upgrade-{id}-{staged.Count}.part", ct));
                var swap = new Swap(book.Id, root, old, staged.ToArray());
                var json = JsonSerializer.Serialize(swap);
                current.JobData[Pending] = json;
                await db.SaveChangesAsync(ct);
                prepared = true;
                job.JobData[Pending] = json;

                await using var tx = await db.Database.BeginTransactionAsync(ct);
                var persisted = await db.Audiobooks.Include(b => b.QualityProfile).Include(b => b.Files).SingleAsync(b => b.Id == book.Id, ct);
                if (persisted.BasePath != root || persisted.QualityProfileId != book.QualityProfileId ||
                    JsonSerializer.Serialize(persisted.QualityProfile?.Qualities) != JsonSerializer.Serialize(book.QualityProfile?.Qualities) ||
                    !persisted.Files!.Select(f => (f.Id, f.Path)).OrderBy(f => f.Id)
                        .SequenceEqual(book.Files!.Select(f => (f.Id, f.Path)).OrderBy(f => f.Id)))
                    throw Review("Library membership changed during staging.");

                foreach (var member in old) await RenameAsync(member, true, ct);
                foreach (var member in staged) await RenameAsync(member, false, ct);
                db.AudiobookFiles.RemoveRange(persisted.Files!);
                foreach (var f in files)
                {
                    var identity = await identities.ResolveAsync(book, f.Destination, ct);
                    if (identity.State != PathIdentityState.Valid) throw Review("Replacement identity unavailable.");
                    var m = f.Metadata;
                    var row = new AudiobookFile
                    {
                        AudiobookId = book.Id, Source = "download", Size = f.Proof.Length,
                        DurationSeconds = m.Duration.TotalSeconds, Format = m.Format, Container = m.Container,
                        Codec = m.Codec, Bitrate = m.BitRate, SampleRate = m.SampleRate, Channels = m.Channels
                    };
                    row.ApplyPathIdentity(f.Destination, identity);
                    db.AudiobookFiles.Add(row);
                }
                persisted.FilePath = files[0].Destination;
                persisted.FileSize = required;
                current.JobData.Remove(Pending);
                current.JobData[Download.SourceRetainedMetadataKey] = true;
                current.SetCheckpoint("FilesImported", files.Count);
                current.SetCheckpoint("ReleaseUpgraded");
                db.History.Add(new History
                {
                    AudiobookId = book.Id, AudiobookTitle = book.Title, DownloadId = job.DownloadId.ToUpperInvariant(),
                    Timestamp = DateTime.UtcNow, EventType = "ReleaseUpgraded", Source = "DownloadImport",
                    Outcome = HistoryOutcome.Succeeded, Message = "Previous release retained as recoverable backups.",
                    Data = json
                });
                await db.SaveChangesAsync(ct);
                foreach (var member in staged)
                {
                    using var parent = Parent(member.Path);
                    using var published = parent.OpenExistingFile(Path.GetFileName(member.Path), false);
                    await VerifyAsync(published, member, ct);
                }
                await tx.CommitAsync(ct);
                job.JobData.Remove(Pending);
                job.JobData[Download.SourceRetainedMetadataKey] = true;
                job.SetCheckpoint("FilesImported", files.Count);
                job.SetCheckpoint("ReleaseUpgraded");
            }
            catch (Exception ex) when (ex is not (OutOfMemoryException or StackOverflowException))
            {
                if (prepared)
                {
                    await using var verify = await dbFactory.CreateDbContextAsync();
                    var saved = await verify.DownloadProcessingJobs.SingleAsync(j => j.Id == job.Id);
                    if (saved.HasCheckpoint("FilesImported"))
                    {
                        job.JobData = saved.JobData;
                        return;
                    }
                    if (!saved.JobData.ContainsKey(Pending)) throw Review("Missing recovery journal.");
                    await RollbackAsync(new Swap(book.Id, root, old, staged.ToArray()));
                    saved.JobData.Remove(Pending);
                    await verify.SaveChangesAsync();
                    job.JobData.Remove(Pending);
                }
                else
                {
                    await RollbackAsync(new Swap(book.Id, root, [], staged.ToArray()));
                }
                if (ex is ApplicationConflictException or OperationCanceledException) throw;
                throw new ApplicationConflictException("replacement_retry", "Release replacement failed. Original files preserved.", ex);
            }
        }

        public async Task SkipQualityAsync(
            string jobId,
            string correlationId,
            IReadOnlyCollection<ImportResult> results,
            CancellationToken ct)
        {
            if (!ImportResult.AllQualitySkipped(results))
            {
                throw new InvalidOperationException("Quality rejection requires an entirely skipped batch.");
            }

            await using var db = await dbFactory.CreateDbContextAsync(ct);
            await using var transaction = db.Database.IsRelational()
                ? await db.Database.BeginTransactionAsync(ct)
                : null;
            var job = await db.DownloadProcessingJobs.FindAsync([jobId], ct)
                ?? throw new InvalidOperationException($"Import job {jobId} no longer exists");
            if (job.HasCheckpoint(HistoryEvents.QualitySkipped))
            {
                return;
            }

            var download = await db.Downloads.FindAsync([job.DownloadId], ct)
                ?? throw new InvalidOperationException($"Download {job.DownloadId} no longer exists");
            if (job.HasCheckpoint("FilesImported") || job.Status != ProcessingJobStatus.Processing ||
                download.Status != DownloadStatus.ImportPending)
            {
                throw new InvalidOperationException($"Import job {jobId} is no longer eligible for quality rejection.");
            }

            var now = DateTime.UtcNow;
            void Record(string kind, string title, string? reason) => db.History.Add(new History
            {
                AudiobookId = download.AudiobookId,
                AudiobookTitle = download.Title,
                SourceTitle = title,
                DownloadId = download.Id.ToUpperInvariant(),
                DownloadClientId = download.DownloadClientId,
                EventType = kind,
                Outcome = HistoryOutcome.Skipped,
                Source = "DownloadImport",
                Message = reason,
                Timestamp = now,
                CorrelationId = correlationId
            });

            foreach (var result in results)
            {
                Record(HistoryEvents.FileSkipped, Path.GetFileName(result.SourcePath) ?? download.Title, result.Message);
            }

            var reason = results.First().Message;
            Record(HistoryEvents.QualitySkipped, download.Title, reason);
            download.SetStatus(DownloadStatus.QualitySkipped);
            download.ActiveAudiobookDeduplicationKey = null;
            download.SetMetadata(Download.SourceRetainedMetadataKey, true);
            job.JobData[Download.SourceRetainedMetadataKey] = true;
            job.SetCheckpoint(HistoryEvents.QualitySkipped, reason);
            job.MarkAsCompleted();
            job.ActiveDeduplicationKey = null;

            await db.SaveChangesAsync(ct);
            if (transaction != null)
            {
                await transaction.CommitAsync(ct);
            }
        }

        public async Task FinalizeAsync(
            string jobId,
            string downloadId,
            int audiobookId,
            string title,
            string downloadClientId,
            string correlationId,
            bool? sourceRetained,
            Dictionary<string, object>? details = null,
            CancellationToken ct = default)
        {
            await using var db = await dbFactory.CreateDbContextAsync(ct);
            var job = await db.DownloadProcessingJobs.FindAsync([jobId], ct)
                ?? throw new InvalidOperationException($"Import job {jobId} no longer exists");
            var download = await db.Downloads.FindAsync([downloadId], ct)
                ?? throw new InvalidOperationException($"Download {downloadId} no longer exists");

            if (job.Status == ProcessingJobStatus.Completed && download.Status == DownloadStatus.Moved)
            {
                return;
            }

            if (!job.HasCheckpoint("FilesImported") ||
                !job.HasCheckpoint("ClientMarkedImported") ||
                !job.HasCheckpoint("ScanEnqueued"))
            {
                throw new InvalidOperationException($"Import job {jobId} cannot be finalized before all checkpoints complete");
            }

            var durableDetails = details == null
                ? new Dictionary<string, object>()
                : new Dictionary<string, object>(details);
            durableDetails["SourceRetentionKnown"] = sourceRetained.HasValue;
            if (sourceRetained.HasValue)
            {
                durableDetails[Download.SourceRetainedMetadataKey] = sourceRetained.Value;
            }

            var alreadyRecorded = await db.History.AnyAsync(
                h => h.CorrelationId == correlationId &&
                     h.EventType == HistoryEvents.Imported &&
                     h.Outcome == HistoryOutcome.Succeeded,
                ct);
            if (!alreadyRecorded)
            {
                db.History.Add(new History
                {
                    AudiobookId = audiobookId,
                    AudiobookTitle = title,
                    SourceTitle = title,
                    DownloadId = downloadId.ToUpperInvariant(),
                    DownloadClientId = downloadClientId,
                    EventType = HistoryEvents.Imported,
                    Outcome = HistoryOutcome.Succeeded,
                    Source = "DownloadImport",
                    Message = "Download import committed",
                    Timestamp = DateTime.UtcNow,
                    CorrelationId = correlationId,
                    Data = JsonSerializer.Serialize(durableDetails)
                });
            }

            download.Imported();
            download.ActiveAudiobookDeduplicationKey = null;
            download.LastImportedAt = DateTime.UtcNow;
            if (sourceRetained.HasValue)
            {
                download.SetMetadata(Download.SourceRetainedMetadataKey, sourceRetained.Value);
            }
            else
            {
                download.Metadata.Remove(Download.SourceRetainedMetadataKey);
            }
            job.MarkAsCompleted();
            job.ActiveDeduplicationKey = null;
            job.SetCheckpoint("ImportCommitted");

            await db.SaveChangesAsync(ct);

            // The Moved status is written here rather than through the download service, so its
            // status-change hook never sees this transition. Announce completion only once the
            // files and library records are committed; a repeat call returns above and stays quiet.
            await notificationService.OnDownloadImportedAsync(download);
        }
    }
}
