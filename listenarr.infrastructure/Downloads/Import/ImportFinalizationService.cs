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
using Listenarr.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Infrastructure.Downloads.Import
{
    public sealed class ImportFinalizationService(
        IDbContextFactory<ListenArrDbContext> dbFactory,
        INotificationService notificationService) : IImportFinalizationService
    {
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
