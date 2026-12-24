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

namespace Listenarr.Infrastructure.Downloads.Processing
{
    public partial class DownloadProcessingJobProcessor
    {


        private static string DescribeImportOperationFailure(InvalidOperationException exception) =>
            DescribePostImportFailure("Unable to import download files", exception);
        private static string DescribePostImportFailure(string operation, Exception exception)
        {
            var details = ExceptionLogDiagnostics.Describe(exception);
            return details.HttpStatus is >= 100 and <= 599
                ? $"{operation} ({details.Type}, HTTP {details.HttpStatus})."
                : $"{operation} ({details.Type}).";
        }
        private static async Task ScheduleRetryAsync(
            DownloadProcessingJob job,
            IDownloadProcessingJobService jobService,
            IHistoryRepository historyRepository,
            Download download,
            Audiobook audiobook,
            string correlationId,
            string reason,
            CancellationToken ct,
            int initialDelaySeconds = 30)
        {
            job.ScheduleRetry(reason, initialDelaySeconds);
            await jobService.UpdateJobAsync(job);
            var exhausted = job.Status == ProcessingJobStatus.Failed;
            await RecordHistoryAsync(
                historyRepository,
                download,
                audiobook,
                exhausted ? HistoryEvents.ImportFailed : HistoryEvents.ImportRetry,
                exhausted ? HistoryOutcome.Failed : HistoryOutcome.Retrying,
                correlationId,
                reason,
                new Dictionary<string, object>
                {
                    ["JobId"] = job.Id,
                    ["RetryCount"] = job.RetryCount
                },
                ct);
        }

        private static async Task FailImportAsync(
            DownloadProcessingJob job,
            IDownloadProcessingJobService jobService,
            IHistoryRepository historyRepository,
            Download download,
            Audiobook audiobook,
            string correlationId,
            string reason,
            CancellationToken ct,
            IReadOnlyCollection<ImportResult>? failedResults = null)
        {
            await jobService.UpdateJobAsync(job.MarkAsFailed(reason));
            var details = new Dictionary<string, object>
            {
                ["JobId"] = job.Id,
                ["RetryCount"] = job.RetryCount
            };
            if (failedResults is { Count: > 0 })
            {
                details["FailedResults"] = failedResults.Select(result => new
                {
                    result.Action,
                    result.RequestedAction,
                    result.EffectiveAction,
                    result.SourceDisposition,
                    result.WarningCode,
                    result.SourcePath,
                    result.FinalPath,
                    result.Message,
                    result.WasRegisteredToAudiobook
                }).ToArray();
            }

            await RecordHistoryAsync(
                historyRepository,
                download,
                audiobook,
                HistoryEvents.ImportFailed,
                HistoryOutcome.Failed,
                correlationId,
                reason,
                details,
                ct);
        }

        private static Task RecordHistoryAsync(
            IHistoryRepository historyRepository,
            Download download,
            Audiobook audiobook,
            string eventType,
            HistoryOutcome outcome,
            string correlationId,
            string message,
            Dictionary<string, object> details,
            CancellationToken ct) =>
            historyRepository.AddAsync(new History
            {
                AudiobookId = audiobook.Id,
                AudiobookTitle = audiobook.Title,
                SourceTitle = download.Title,
                DownloadId = download.Id.ToUpperInvariant(),
                DownloadClientId = download.DownloadClientId,
                EventType = eventType,
                Outcome = outcome,
                Source = "DownloadImport",
                Message = message,
                Error = outcome == HistoryOutcome.Failed ? message : null,
                Timestamp = DateTime.UtcNow,
                CorrelationId = correlationId,
                Data = JsonSerializer.Serialize(details)
            }, ct);

        private static async Task RecordFileResultHistoryAsync(
            IHistoryRepository historyRepository,
            Download download,
            Audiobook audiobook,
            string jobId,
            ImportResult result,
            string correlationId,
            CancellationToken ct)
        {
            var outcome = string.IsNullOrWhiteSpace(result.SourcePath) || string.IsNullOrWhiteSpace(result.FinalPath)
                ? HistoryOutcome.Skipped
                : HistoryOutcome.Succeeded;
            var eventType = outcome == HistoryOutcome.Skipped
                ? HistoryEvents.FileSkipped
                : result.Action == Listenarr.Domain.Audiobooks.Enumerations.FileAction.Move
                    ? HistoryEvents.FileMoved
                    : HistoryEvents.FileCopied;
            await historyRepository.AddAsync(new History
            {
                AudiobookId = audiobook.Id,
                AudiobookTitle = audiobook.Title,
                SourceTitle = Path.GetFileName(result.FinalPath ?? result.SourcePath ?? download.Title),
                DownloadId = download.Id.ToUpperInvariant(),
                DownloadClientId = download.DownloadClientId,
                EventType = eventType,
                Outcome = outcome,
                Source = "DownloadImport",
                Message = result.Message ?? $"{result.Action} completed",
                Timestamp = DateTime.UtcNow,
                CorrelationId = correlationId,
                Data = JsonSerializer.Serialize(new
                {
                    JobId = jobId,
                    result.Action,
                    result.RequestedAction,
                    result.EffectiveAction,
                    result.SourceDisposition,
                    result.WarningCode,
                    result.SourcePath,
                    result.FinalPath,
                    result.WasRegisteredToAudiobook
                })
            }, ct);
        }
    }
}
