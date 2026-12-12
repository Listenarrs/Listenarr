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
        // A job stopped before it failed: the queue keeps Canceled (or the Failed the page gave it), and
        // the stop was announced when it happened, so there is no failure to report and no second
        // event. Its token is canceled only by that stop, under the job's lock
        private bool ReportCanceledFailure(UnmatchedScanJob unmatchedScanJob, Exception scanException)
        {
            if (!unmatchedScanJob.CancellationToken.IsCancellationRequested
                && !string.Equals(unmatchedScanJob.Snapshot().Status, UnmatchedScanStatus.Canceled, StringComparison.Ordinal)) return false;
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

        // Announces each job stopped from outside (canceled by the user, failed by the page), queued or
        // running, as soon as it is stopped: the queue hands each over once, and this is the only place
        // that announces such a stop. Ends with its token
        private async Task AnnounceStoppedAsync(CancellationToken stoppingToken)
        {
            try
            {
                await foreach (var stoppedJob in queue.Stopped.ReadAllAsync(stoppingToken))
                    await PublishStoppedAsync(stoppedJob, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Stopped: nothing left to announce
            }
        }

        // The page knows a job by its external id: the events name it, never the job's id
        private async Task PublishStoppedAsync(UnmatchedScanJob unmatchedScanJob, CancellationToken stoppingToken)
        {
            try
            {
                var stopped = unmatchedScanJob.Snapshot();
                // A job the page failed is announced as the failure it is, with the reason it gave; any other stop is a cancel
                object notification = stopped.Status == UnmatchedScanStatus.Failed
                    ? new
                    {
                        jobExternalId = unmatchedScanJob.JobExternalId,
                        count = 0,
                        error = UnmatchedScanPublicError.FromInternal(stopped.Error, stopped.ErrorReason),
                        errorReason = stopped.ErrorReason
                    }
                    : new { jobExternalId = unmatchedScanJob.JobExternalId, count = 0, canceled = true };
                await hubContext.Clients.All.SendAsync("UnmatchedScanComplete", notification, stoppingToken);
            }
            catch (Exception notificationException) when (
                notificationException is OperationCanceledException
                    ? !stoppingToken.IsCancellationRequested
                    : WorkerExceptionClassifier.IsNonFatal(notificationException))
            {
                logger.LogWarning(
                    notificationException,
                    "Unmatched scan job {JobId} was stopped, but its notification could not be published",
                    unmatchedScanJob.Id);
            }
        }
    }
}
