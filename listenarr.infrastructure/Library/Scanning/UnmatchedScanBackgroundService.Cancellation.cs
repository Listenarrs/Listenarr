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
        // A job canceled before it failed: the queue keeps Canceled, and the cancel was announced
        // when it happened, so there is no failure to report and no second event
        private bool ReportCanceledFailure(UnmatchedScanJob unmatchedScanJob, Exception scanException)
        {
            if (!string.Equals(unmatchedScanJob.Snapshot().Status, UnmatchedScanStatus.Canceled, StringComparison.Ordinal)) return false;
            metrics.Increment("worker.unmatchedscanbackgroundservice.job.canceled");
            logger.LogInformation(
                scanException,
                "Unmatched scan job {JobId} stopped with an error after being canceled",
                unmatchedScanJob.Id);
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

        // Announces each canceled job, queued or running, as soon as it is canceled: the queue hands
        // each over once, and this is the only place that announces a cancel. Ends with its token
        private async Task AnnounceCanceledAsync(CancellationToken stoppingToken)
        {
            try
            {
                await foreach (var canceledJob in queue.Canceled.ReadAllAsync(stoppingToken))
                    await PublishCanceledAsync(canceledJob, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Stopped: nothing left to announce
            }
        }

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
