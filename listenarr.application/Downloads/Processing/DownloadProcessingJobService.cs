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

using Listenarr.Application.Common;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Downloads.Processing
{
    /// <summary>
    /// Service for managing download post-processing queue with retry capabilities
    /// </summary>
    public class DownloadProcessingJobService(
        IDownloadProcessingJobRepository jobRepository,
        ILogger<DownloadProcessingJobService> logger,
        TimeProvider timeProvider) : IDownloadProcessingJobService
    {
        private static readonly ProcessingJobStatus[] TerminalCleanupStatuses =
            [ProcessingJobStatus.Completed, ProcessingJobStatus.Failed];

        public async Task<string> EnqueueAsync(Download download)
        {
            var now = DateTime.UtcNow;
            var recentCompletedCutoff = now.AddSeconds(-300);

            var existingActive = await jobRepository.GetActiveByDownloadIdAsync(download.Id);
            if (existingActive != null)
            {
                logger.LogInformation("Duplicate enqueue prevented - returning existing active job {JobId} for download {DownloadId}", existingActive.Id, download.Id);
                return existingActive.Id;
            }

            var recentCompleted = await jobRepository.GetRecentCompletedByDownloadIdAsync(download.Id, recentCompletedCutoff);
            if (recentCompleted != null)
            {
                logger.LogInformation("Download {DownloadId} has a recent completed job {JobId} (within cooldown), not queuing new job", download.Id, recentCompleted.Id);
                return recentCompleted.Id;
            }

            if (download.Status != DownloadStatus.Completed)
            {
                throw new InvalidOperationException($"Trying to enqueue an import job for download {download.Id} with status {download.Status}: Status should be Completed");
            }

            return await AddJobAsync(download);
        }

        public async Task<string> RequeueAsync(Download download)
        {
            var existingActive = await jobRepository.GetActiveByDownloadIdAsync(download.Id);
            if (existingActive != null)
            {
                return existingActive.Id;
            }

            var lastAttempt = (await jobRepository.GetByDownloadIdAsync(download.Id))
                .Where(j => j.Status is ProcessingJobStatus.Failed or ProcessingJobStatus.Completed)
                .OrderByDescending(j => j.CreatedAt)
                .FirstOrDefault();
            var failedJob = lastAttempt?.Status == ProcessingJobStatus.Failed ? lastAttempt : null;
            if (failedJob == null)
            {
                // A late request can arrive after the import already finished (for example a stale retry that
                // overwrote the download status). The completed job holds the checkpoints, so adding a fresh
                // job without them would re-run the import against a source that has already been moved.
                var recentCompleted = await jobRepository.GetRecentCompletedByDownloadIdAsync(download.Id, DateTime.UtcNow.AddSeconds(-300));
                if (recentCompleted != null && !recentCompleted.HasCheckpoint(HistoryEvents.QualitySkipped))
                {
                    logger.LogInformation("Download {DownloadId} has a recent completed job {JobId}, not requeuing", download.Id, recentCompleted.Id);
                    return recentCompleted.Id;
                }

                return await AddJobAsync(download);
            }

            var failedCompletedAt = failedJob.CompletedAt;
            if (await jobRepository.TryRequeueFailedAsync(failedJob.Requeue("Requeued for another import attempt"), failedCompletedAt))
            {
                logger.LogInformation("Requeued failed job {JobId} for download {DownloadId}", failedJob.Id, download.Id);
                return failedJob.Id;
            }

            // A concurrent request or the worker already moved the job on: keep what they saved.
            var current = await jobRepository.GetActiveByDownloadIdAsync(download.Id)
                ?? await jobRepository.GetByIdAsync(failedJob.Id);
            if (current?.Status == ProcessingJobStatus.Failed && current.CompletedAt == failedCompletedAt)
            {
                // Still the failure this request saw, so something else blocked the first attempt (for example
                // another active job that has since finished): try once more. A job that failed again after
                // this request loaded it has advanced and is left alone.
                if (await jobRepository.TryRequeueFailedAsync(current.Requeue("Requeued for another import attempt"), failedCompletedAt))
                {
                    logger.LogInformation("Requeued failed job {JobId} for download {DownloadId}", current.Id, download.Id);
                    return current.Id;
                }

                current = await jobRepository.GetActiveByDownloadIdAsync(download.Id)
                    ?? await jobRepository.GetByIdAsync(current.Id);
            }

            if (current == null)
            {
                return await AddJobAsync(download);
            }

            logger.LogInformation("Failed job {JobId} for download {DownloadId} was already requeued, keeping job {CurrentJobId}", failedJob.Id, download.Id, current.Id);
            return current.Id;
        }

        private async Task<string> AddJobAsync(Download download)
        {
            var job = new DownloadProcessingJob
            {
                DownloadId = download.Id,
                JobType = ProcessingJobType.MoveOrCopyFile,
                SourcePath = download.DownloadPath,
                DownloadClientId = download.DownloadClientId,
                Priority = 5,
                Status = ProcessingJobStatus.Pending,
                JobData = new Dictionary<string, object>
                {
                    ["CorrelationId"] = download.Id.ToUpperInvariant()
                }
            };

            try
            {
                job = await jobRepository.AddAsync(job);
            }
            catch (UniqueConstraintViolationException)
            {
                var existingActive = await jobRepository.GetActiveByDownloadIdAsync(download.Id);
                if (existingActive != null)
                {
                    logger.LogInformation(
                        "Concurrent duplicate enqueue prevented - returning existing active job {JobId} for download {DownloadId}",
                        existingActive.Id,
                        download.Id);
                    return existingActive.Id;
                }

                throw;
            }
            logger.LogInformation("Queued download {DownloadId} for post-processing: {JobId}", download.Id, job.Id);
            return job.Id;
        }

        public async Task<DownloadProcessingJob?> GetNextJobAsync()
        {
            var jobs = await jobRepository.GetJobsByStatusAsync(ProcessingJobStatus.Pending);
            var now = timeProvider.GetUtcNow().UtcDateTime;
            return jobs
                .Where(j => j.NextRetryAt == null || j.NextRetryAt <= now)
                .OrderByDescending(j => j.Priority)
                // Rejoin the queue when the delay expires, behind jobs already waiting.
                .ThenBy(j => j.NextRetryAt ?? j.CreatedAt)
                .ThenBy(j => j.NextRetryAt.HasValue)
                .ThenBy(j => j.Id, StringComparer.Ordinal)
                .FirstOrDefault();
        }

        public async Task<List<DownloadProcessingJob>> GetRetryJobsAsync()
            => await jobRepository.GetDueRetryJobsAsync();

        public async Task UpdateJobAsync(DownloadProcessingJob job)
            => await jobRepository.UpdateAsync(job);

        public async Task<DownloadProcessingJob?> GetJobAsync(string jobId)
            => await jobRepository.GetByIdAsync(jobId);

        public async Task<List<DownloadProcessingJob>> GetJobsForDownloadAsync(string downloadId)
            => await jobRepository.GetByDownloadIdAsync(downloadId);

        public async Task<QueueStats> GetStatsAsync()
            => await jobRepository.GetStatsAsync();

        public async Task CleanupOldJobsAsync(int retentionDays = 7, CancellationToken cancellationToken = default)
        {
            // Retention policy belongs in the application layer so repositories remain thin
            // persistence adapters and cannot silently widen cleanup to active jobs later.
            var cutoffUtc = timeProvider
                .GetUtcNow()
                .UtcDateTime
                .AddDays(-retentionDays);

            var removed = await jobRepository.DeleteCompletedBeforeAsync(
                TerminalCleanupStatuses,
                cutoffUtc,
                cancellationToken);

            if (removed > 0)
            {
                logger.LogInformation(
                    "Cleaned up {Count} old processing jobs older than {Days} days",
                    removed,
                    retentionDays);
            }
        }

        public async Task<List<DownloadProcessingJob>> GetRecentActivityAsync(int count = 50)
            => await jobRepository.GetRecentAsync(count);

        /// <summary>
        /// Reset jobs that were stuck in Processing status from a previous session (e.g., after crash or restart).
        /// </summary>
        public async Task ResetStuckJobsAsync(CancellationToken cancellationToken = default)
        {
            var stuckJobs = await jobRepository.GetStuckProcessingJobsAsync(cancellationToken);
            if (stuckJobs.Count <= 0)
            {
                return;
            }

            logger.LogInformation("Found {Count} stuck jobs in Processing status, resetting to Pending", stuckJobs.Count);
            foreach (var job in stuckJobs)
            {
                await jobRepository.UpdateAsync(job.UnStuck("Reset from stuck Processing state after service restart"));
            }
        }
    }
}
