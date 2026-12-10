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
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Library.Scanning
{
    public partial class UnmatchedScanBackgroundService
    {
        // A job canceled before it failed: the queue keeps Canceled, and so does what is reported
        private async Task<bool> ReportCanceledFailureAsync(
            UnmatchedScanJob unmatchedScanJob,
            Exception scanException,
            CancellationToken stoppingToken)
        {
            if (!string.Equals(unmatchedScanJob.Snapshot().Status, UnmatchedScanStatus.Canceled, StringComparison.Ordinal)) return false;
            metrics.Increment("worker.unmatchedscanbackgroundservice.job.canceled");
            logger.LogInformation(
                scanException,
                "Unmatched scan job {JobId} stopped with an error after being canceled",
                unmatchedScanJob.Id);
            await PublishCanceledUnlessAnnouncedAsync(unmatchedScanJob, stoppingToken);
            return true;
        }

        private void RecordFailure(Guid unmatchedScanJobId, Exception scanException, CancellationToken stoppingToken)
        {
            try
            {
                queue.UpdateJob(
                    unmatchedScanJobId,
                    UnmatchedScanStatus.Failed,
                    error: scanException.Message,
                    errorReason: UnmatchedScanFailure.ReasonOf(scanException));
            }
            catch (OperationCanceledException statusException) when (
                !stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning(
                    statusException,
                    "Unmatched scan job {JobId} failed, but its failed status update was canceled internally",
                    unmatchedScanJobId);
            }
            catch (Exception statusException) when (
                WorkerExceptionClassifier.IsNonFatal(statusException))
            {
                logger.LogWarning(
                    statusException,
                    "Unmatched scan job {JobId} failed, but its failed status could not be recorded",
                    unmatchedScanJobId);
            }
        }

        // Announces each job canceled while it waited, as soon as it is canceled, until the host stops
        private async Task AnnounceCanceledWhileQueuedAsync(CancellationToken stoppingToken)
        {
            try
            {
                await foreach (var canceledJob in queue.CanceledWhileQueued.ReadAllAsync(stoppingToken))
                    await PublishCanceledAsync(canceledJob, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // The host stops: nothing left to announce
            }
        }

        // A job canceled while it waited was announced then: never twice
        private Task PublishCanceledUnlessAnnouncedAsync(UnmatchedScanJob unmatchedScanJob, CancellationToken stoppingToken) =>
            unmatchedScanJob.Snapshot().CanceledWhileQueued
                ? Task.CompletedTask
                : PublishCanceledAsync(unmatchedScanJob, stoppingToken);

        // The page knows a job by its external id: the events name it, never the job's id
        private async Task PublishCanceledAsync(UnmatchedScanJob unmatchedScanJob, CancellationToken stoppingToken)
        {
            try
            {
                await hubContext.Clients.All.SendAsync(
                    "UnmatchedScanComplete",
                    new { jobExternalId = unmatchedScanJob.Snapshot().JobExternalId, count = 0, canceled = true },
                    stoppingToken);
            }
            catch (Exception notificationException) when (
                notificationException is OperationCanceledException
                    ? !stoppingToken.IsCancellationRequested
                    : WorkerExceptionClassifier.IsNonFatal(notificationException))
            {
                logger.LogWarning(
                    notificationException,
                    "Unmatched scan job {JobId} was canceled, but its notification could not be published",
                    unmatchedScanJob.Id);
            }
        }
    }
}
