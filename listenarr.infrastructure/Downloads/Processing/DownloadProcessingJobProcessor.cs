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
using Listenarr.Application.Common.Exceptions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.DependencyInjection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Listenarr.Infrastructure.Downloads.Processing
{
    /// <summary>
    /// Process the download processing jobs queued
    /// </summary>
    public partial class DownloadProcessingJobProcessor(
        IServiceScopeFactory scopeFactory,
        ILogger<DownloadProcessingJobProcessor> logger,
        IAppMetricsService metrics,
        IScanQueueService scanQueueService,
        ILibraryFilesystemReadiness filesystemReadiness) : BackgroundService, IDownloadImportProcessor
    {
        private readonly TimeSpan _processingInterval = TimeSpan.FromSeconds(10); // Check every 10 seconds

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            logger.LogInformation("Download Processing Background Service waiting for library filesystem initialization");
            await filesystemReadiness.WaitUntilReadyAsync(stoppingToken);
            logger.LogInformation("Download Processing Background Service started");

            // On startup, reset any jobs stuck in Processing status (from previous crash/restart)
            try
            {
                using var scope = scopeFactory.CreateScope();
                var downloadProcessingJobService = scope.ServiceProvider.GetRequiredService<IDownloadProcessingJobService>();
                await downloadProcessingJobService.ResetStuckJobsAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                logger.LogInformation("Download processing startup reset canceled during shutdown");
            }
            catch (OperationCanceledException ex)
            {
                logger.LogWarning("Download processing startup reset canceled/timed out; continuing. Failure={Failure}", ExceptionLogDiagnostics.Describe(ex));
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogError("Failed to reset stuck jobs on startup. Failure={Failure}", ExceptionLogDiagnostics.Describe(ex));
            }

            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    await ProcessQueueAsync(stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
                catch (OperationCanceledException ex)
                {
                    logger.LogWarning("Download processing cycle canceled/timed out; continuing. Failure={Failure}", ExceptionLogDiagnostics.Describe(ex));
                }
                catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                {
                    logger.LogError("Error processing download queue. Failure={Failure}", ExceptionLogDiagnostics.Describe(ex));
                }

                try
                {
                    await Task.Delay(_processingInterval, stoppingToken);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }

            logger.LogInformation("Download Processing Background Service stopped");
        }

        public async Task ProcessQueueAsync(CancellationToken cancellationToken)
        {
            await filesystemReadiness.WaitUntilReadyAsync(cancellationToken);

            using var scope = scopeFactory.CreateScope();
            var downloadProcessingJobService = scope.ServiceProvider.GetRequiredService<IDownloadProcessingJobService>();
            var downloadRepository = scope.ServiceProvider.GetRequiredService<IDownloadRepository>();
            var downloadService = scope.ServiceProvider.GetRequiredService<IDownloadService>();

            var job = await downloadProcessingJobService.GetNextJobAsync();
            if (job == null)
            {
                return;
            }

            using var logScope = logger.BeginScope(new Dictionary<string, object?>
            {
                ["JobId"] = job.Id,
                ["DownloadId"] = job.DownloadId,
                ["CorrelationId"] = job.GetOrCreateCorrelationId()
            });
            try
            {
                await ProcessJobAsync(job, cancellationToken);
            }
            catch (DownloadProcessingException exception)
            {
                logger.LogError("Job {JobId} failed. Failure={Failure}", job.Id, ExceptionLogDiagnostics.Describe(exception));
                await downloadProcessingJobService.UpdateJobAsync(job.MarkAsFailed(exception.SafeDetail));
            }

            if (job.Status == ProcessingJobStatus.Failed)
            {
                // Unable to process import job and retries exceeded
                var download = await downloadRepository.GetByIdAsync(job.DownloadId);
                if (download == null)
                {
                    logger.LogError($"Download {job.DownloadId} disappeared after job {job.Id} failed");
                    return;
                }

                await downloadService.UpdateAsync(
                    download.Blocked(
                        "Unable to import the download",
                        $"See the log of job {job.Id} for more information"));
            }
        }

        /// <summary>
        /// Make sure the job is consistent, recover all related files and 
        /// send them for processing to IDownloadImportService
        /// </summary>
        /// <param name="job"></param>
        /// <param name="cancellationToken"></param>
        /// <returns></returns>
        /// <exception cref="DownloadProcessingException"></exception>
        public async Task ProcessJobAsync(DownloadProcessingJob job, CancellationToken cancellationToken)
        {
            logger.LogInformation($"Processing job {job.Id} for download {job.DownloadId}: {job.JobType}");

            using var scope = scopeFactory.CreateScope();
            var downloadRepository = scope.ServiceProvider.GetRequiredService<IDownloadRepository>();
            var downloadProcessingJobService = scope.ServiceProvider.GetRequiredService<IDownloadProcessingJobService>();
            var download = await downloadRepository.GetByIdAsync(job.DownloadId);
            if (download == null)
            {
                throw new DownloadProcessingException(DownloadProcessingFailure.MissingDownload);
            }

            if (download.Status == DownloadStatus.Moved)
            {
                job.AddLogEntry($"Download {download.Id} is already imported; completing stale import job without work");
                await downloadProcessingJobService.UpdateJobAsync(job.MarkAsCompleted());
                return;
            }

            if (!download.AwaitsImportation())
            {
                throw new DownloadProcessingException(DownloadProcessingFailure.NotReady);
            }

            if (string.IsNullOrEmpty(download.DownloadPath))
            {
                throw new DownloadProcessingException(DownloadProcessingFailure.MissingPath);
            }

            if (download.AudiobookId == null)
            {
                throw new DownloadProcessingException(DownloadProcessingFailure.MissingAudiobook);
            }

            if (download.DownloadClientId == null)
            {
                throw new DownloadProcessingException(DownloadProcessingFailure.MissingClient);
            }

            var audiobookRepository = scope.ServiceProvider.GetRequiredService<IAudiobookRepository>();
            var audiobook = await audiobookRepository.GetByIdAsync((int)download.AudiobookId);
            if (audiobook == null)
            {
                throw new DownloadProcessingException(DownloadProcessingFailure.AudiobookUnavailable);
            }

            var isDirectDownload = string.Equals(download.DownloadClientId, DirectDownloadMetadataKeys.ClientId, StringComparison.OrdinalIgnoreCase);
            DownloadClientConfiguration? client = null;
            if (!isDirectDownload)
            {
                var configurationService = scope.ServiceProvider.GetRequiredService<IConfigurationService>();
                client = await configurationService.GetDownloadClientConfigurationAsync(download.DownloadClientId);
                if (client == null)
                {
                    throw new DownloadProcessingException(DownloadProcessingFailure.ClientUnavailable);
                }
            }

            var downloadService = scope.ServiceProvider.GetRequiredService<IDownloadService>();
            var historyRepository = scope.ServiceProvider.GetRequiredService<IHistoryRepository>();
            var correlationId = job.GetOrCreateCorrelationId();

            // Settings > Download exposes this as Missing-source Retry Initial Delay. Read once
            // per attempt rather than per failure branch, so every retry this method schedules
            // waits the same configured amount.
            var applicationSettings = await scope.ServiceProvider
                .GetRequiredService<IConfigurationService>()
                .GetApplicationSettingsAsync();
            var retryInitialDelaySeconds = Math.Max(1, applicationSettings?.MissingSourceRetryInitialDelaySeconds ?? 30);

            // Settings > Download exposes this as Missing-source Max Retries. Applied to the job on
            // each attempt rather than baked in when it was queued, for two reasons: the budget then
            // follows the current setting for jobs already in flight, and DownloadProcessingJobService
            // stays clear of IConfigurationService, which a registration test deliberately pins.
            job.MaxRetries = Math.Max(0, applicationSettings?.MissingSourceMaxRetries ?? 3);

            await downloadService.UpdateAsync(download.Importing());
            await downloadProcessingJobService.UpdateJobAsync(job.MarkAsProcessing());
            await RecordHistoryAsync(
                historyRepository,
                download,
                audiobook,
                HistoryEvents.ImportStarted,
                HistoryOutcome.Requested,
                correlationId,
                $"Import attempt {job.RetryCount + 1} started",
                new Dictionary<string, object> { ["JobId"] = job.Id, ["Attempt"] = job.RetryCount + 1 },
                cancellationToken);

            if (!job.HasCheckpoint("FilesImported"))
            {
                if (isDirectDownload &&
                    (string.IsNullOrEmpty(download.DownloadPath) || (!File.Exists(download.DownloadPath) && !Directory.Exists(download.DownloadPath))))
                {
                    metrics.Increment("processing.source_missing");
                    await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                        correlationId, $"Direct-download source path not found at processing time: {download.DownloadPath}", cancellationToken, retryInitialDelaySeconds);
                    return;
                }

                QueueItem queueItem;
                List<string> files;
                try
                {
                    var downloadItemService = scope.ServiceProvider.GetRequiredService<IDownloadItemService>();
                    // External client DownloadPath may be stale or missing. Client-specific
                    // import resolvers own recovery from queue/history before the processor
                    // decides the source is unavailable.
                    queueItem = await downloadItemService.GetImportItemAsync(download, cancellationToken);
                    if (queueItem?.SourceFiles == null)
                    {
                        await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                            correlationId, isDirectDownload
                                ? "Unable to resolve the local direct-download file"
                                : "Unable to fetch the download from the download client", cancellationToken, retryInitialDelaySeconds);
                        return;
                    }

                    job.AddLogEntry($"Resolved {queueItem.SourceFiles.Count} file(s) for import");
                    files = [.. queueItem.SourceFiles.Where(File.Exists)];
                    job.AddLogEntry($"{files.Count} file(s) remaining after checking which ones are effectively on disk");
                }
                catch (DownloadProcessingException exception)
                {
                    await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                        correlationId, exception.SafeDetail, cancellationToken, retryInitialDelaySeconds);
                    return;
                }

                if (files.Count == 0 || files.Count != queueItem.SourceFiles.Count)
                {
                    var reason = files.Count == 0
                        ? "No importable files found"
                        : "Files reported by the download client and files on disk do not match";
                    await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                        correlationId, reason, cancellationToken, retryInitialDelaySeconds);
                    return;
                }

                List<ImportResult> results;
                try
                {
                    var downloadImportService = scope.ServiceProvider.GetRequiredService<IDownloadImportService>();
                    var retainSource = !isDirectDownload && queueItem.CanMoveFiles != true
                        || bool.TryParse(download.GetMetadataString(Download.ImportSourceRetentionRequiredMetadataKey), out var persistedRetention) && persistedRetention
                        || job.TryGetJobDataString(Download.ImportSourceRetentionRequiredMetadataKey, out var retainedJobValue)
                            && bool.TryParse(retainedJobValue, out var retainedJob) && retainedJob;
                    if (retainSource)
                    {
                        // Persist before publication so retry/restart cannot upgrade a
                        // retained operation into destructive Move when client state changes.
                        download.SetMetadata(Download.ImportSourceRetentionRequiredMetadataKey, true);
                        job.JobData[Download.ImportSourceRetentionRequiredMetadataKey] = true;
                        await downloadProcessingJobService.UpdateJobAsync(job);
                        await downloadService.UpdateAsync(download);
                    }
                    var importOptions = new DownloadImportOptions(
                        ForceArchiveExtraction: isDirectDownload && string.Equals(
                            download.GetMetadataString(DirectDownloadMetadataKeys.RequiresArchiveExtraction),
                            bool.TrueString,
                            StringComparison.OrdinalIgnoreCase),
                        CompatibilityBatchId: ResolveCompatibilityBatchId(job.Id),
                        ForceCopyAndRetainSource: retainSource);
                    results = await downloadImportService.ImportDownloadFilesAsync(
                        audiobook,
                        files,
                        cancellationToken,
                        importOptions);
                }
                catch (InvalidOperationException exception)
                {
                    await FailImportAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                        correlationId, DescribeImportOperationFailure(exception), cancellationToken);
                    return;
                }
                catch (ApplicationConflictException exception)
                {
                    await HandleImportConflictAsync(exception, job, downloadProcessingJobService, historyRepository,
                        downloadService, download, audiobook, correlationId, cancellationToken);
                    return;
                }

                foreach (var result in results)
                {
                    if (!string.IsNullOrEmpty(result.Message)) job.AddLogEntry(result.Message);
                }

                var failedResults = results.Where(result => !result.Success).ToList();
                if (failedResults.Count > 0)
                {
                    // A whole import can fail for a reason that clears on its own, such as a source
                    // the download client is still holding open. Every other failure point in this
                    // method takes the bounded retry path; this one did not, so that ended the
                    // download permanently with RetryCount still zero.
                    //
                    // Every file, not some of them. A partial failure stays terminal, as it was
                    // before this change and as it is in Readarr's CompletedDownloadService.
                    // Retrying one would not even reach the import: the retry re-enters this block
                    // from the top, and under the Move completed-file action the files that did
                    // land are gone from the download directory, so the count guard above fails
                    // the job on a mismatch caused by the earlier success and the history entry
                    // loses the per-file failedResults.
                    //
                    // The terminal call is FailImportAsync rather than letting ScheduleRetryAsync
                    // exhaust itself, because only FailImportAsync records failedResults. That is
                    // why the budget rule is restated here rather than left to ScheduleRetry, which
                    // owns it; the two have to stay in step.
                    if (failedResults.Count == results.Count && job.RetryCount < job.MaxRetries)
                    {
                        await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                            correlationId, "Unable to import at least one file for the job (see the log entries)",
                            cancellationToken, retryInitialDelaySeconds);
                    }
                    else
                    {
                        await FailImportAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                            correlationId, "Unable to import at least one file for the job (see the log entries)",
                            cancellationToken, failedResults);
                    }
                    return;
                }

                var wasRegisteredToAudiobook = results.Any(result => result.WasRegisteredToAudiobook);
                if (!wasRegisteredToAudiobook)
                {
                    var audiobookFileRepository = scope.ServiceProvider.GetRequiredService<IAudiobookFileRepository>();
                    var existingAudiobookFiles = await audiobookFileRepository.GetByAudiobookIdAsync(audiobook.Id, cancellationToken);
                    if (existingAudiobookFiles.Count <= 0)
                    {
                        await FailImportAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                            correlationId, "No audio files were registered after file import", cancellationToken);
                        return;
                    }
                }

                foreach (var result in results)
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
                            JobId = job.Id,
                            result.Action,
                            result.RequestedAction,
                            result.EffectiveAction,
                            result.SourceDisposition,
                            result.WarningCode,
                            result.SourcePath,
                            result.FinalPath,
                            result.WasRegisteredToAudiobook
                        })
                    }, cancellationToken);
                }

                job.JobData[Download.SourceRetainedMetadataKey] = results.Any(result =>
                    !string.IsNullOrWhiteSpace(result.SourcePath)
                        && result.SourceDisposition != ImportSourceDisposition.Retired);
                job.SetCheckpoint("FilesImported", results.Count);
                await downloadProcessingJobService.UpdateJobAsync(job);
            }

            if (!job.HasCheckpoint("ClientMarkedImported"))
            {
                if (isDirectDownload)
                {
                    // There is no external client history to mark for DDLs. The
                    // local staged file is already under Listenarr's ownership.
                    job.SetCheckpoint("ClientMarkedImported");
                    await downloadProcessingJobService.UpdateJobAsync(job);
                }
                else
                {
                    var downloadClientGateway = scope.ServiceProvider.GetRequiredService<IDownloadClientGateway>();
                    if (!await downloadClientGateway.MarkItemAsImportedAsync(client!, download, cancellationToken))
                    {
                        await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                            correlationId, $"Unable to mark the item imported in client {client!.Id}", cancellationToken, retryInitialDelaySeconds);
                        return;
                    }

                    job.SetCheckpoint("ClientMarkedImported");
                    await downloadProcessingJobService.UpdateJobAsync(job);
                }
            }

            if (!job.HasCheckpoint("ScanEnqueued"))
            {
                Guid scanJobId;
                try
                {
                    scanJobId = await scanQueueService.EnqueueScanAsync(
                        audiobook,
                        correlationId: correlationId,
                        downloadId: download.Id);
                }
                catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException))
                {
                    await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                        correlationId, DescribePostImportFailure("Unable to enqueue the post-import library scan", exception), cancellationToken, retryInitialDelaySeconds);
                    return;
                }
                job.SetCheckpoint("ScanEnqueued", scanJobId.ToString());
                job.AddLogEntry($"Enqueued scan job {scanJobId} for audiobook {audiobook.Id}");
                await downloadProcessingJobService.UpdateJobAsync(job);
                await RecordHistoryAsync(
                    historyRepository,
                    download,
                    audiobook,
                    HistoryEvents.ScanQueued,
                    HistoryOutcome.Succeeded,
                    correlationId,
                    $"Library scan {scanJobId} queued",
                    new Dictionary<string, object> { ["JobId"] = job.Id, ["ScanJobId"] = scanJobId },
                    cancellationToken);
            }

            var finalizationService = scope.ServiceProvider.GetRequiredService<IImportFinalizationService>();
            bool? sourceRetained = job.TryGetJobDataString(
                    Download.SourceRetainedMetadataKey,
                    out var sourceRetainedValue)
                && bool.TryParse(sourceRetainedValue, out var parsedSourceRetained)
                    ? parsedSourceRetained
                    : null;
            try
            {
                await finalizationService.FinalizeAsync(
                    job.Id,
                    download.Id,
                    audiobook.Id,
                    audiobook.Title ?? download.Title,
                    client?.Id ?? download.DownloadClientId,
                    correlationId,
                    sourceRetained,
                    new Dictionary<string, object>
                    {
                        ["JobId"] = job.Id,
                        ["ScanJobId"] = job.TryGetJobDataString("ScanEnqueuedDetail", out var scanId) ? scanId : string.Empty
                    },
                    cancellationToken);
            }
            catch (InvalidOperationException exception)
            {
                await ScheduleRetryAsync(job, downloadProcessingJobService, historyRepository, download, audiobook,
                    correlationId, DescribePostImportFailure("Unable to commit import finalization", exception), cancellationToken, retryInitialDelaySeconds);
            }
        }

        private static Guid ResolveCompatibilityBatchId(string jobId)
        {
            if (Guid.TryParse(jobId, out var parsed))
            {
                return parsed;
            }

            var hash = SHA256.HashData(
                Encoding.UTF8.GetBytes("download-import:" + jobId));
            return new Guid(hash.AsSpan(0, 16));
        }
    }
}
