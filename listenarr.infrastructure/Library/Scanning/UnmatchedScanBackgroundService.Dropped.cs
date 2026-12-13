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
    // What the pages are told of a job the server drops: it was replaced by a newer scan of its folder, or
    // its hour ended. The queue hands the change over as it writes the record, and nothing is published
    // under its locks: the announcer reads it here
    public partial class UnmatchedScanBackgroundService
    {
        // The event the pages follow a finished scan with (the front subscribes to this name)
        internal const string JobChangedEvent = "UnmatchedScanJobChanged";

        private async Task AnnounceDroppedAsync(CancellationToken stoppingToken)
        {
            try
            {
                await foreach (var change in queue.Dropped.ReadAllAsync(stoppingToken))
                    await PublishChangeAsync(change, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Stopped: nothing left to announce
            }
        }

        // An expiry is announced when its hour is up, not when a request next reaches the queue: nobody
        // may ask, while a page is showing the job as done
        private async Task PurgeAtExpiryAsync(CancellationToken stoppingToken)
        {
            try
            {
                while (true) await queue.PurgeWhenDueAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Stopped: nothing left to purge
            }
        }

        private async Task PublishChangeAsync(UnmatchedScanJobChange change, CancellationToken stoppingToken)
        {
            try
            {
                // replacedBy only for a replaced job: an expired one has no successor to name
                object notification = change.ReplacedBy is { } replacedBy
                    ? new { jobExternalId = change.JobExternalId, status = change.Status, replacedBy }
                    : new { jobExternalId = change.JobExternalId, status = change.Status };
                await hubContext.Clients.All.SendAsync(JobChangedEvent, notification, stoppingToken);
            }
            catch (Exception notificationException) when (
                notificationException is OperationCanceledException
                    ? !stoppingToken.IsCancellationRequested
                    : WorkerExceptionClassifier.IsNonFatal(notificationException))
            {
                logger.LogWarning(
                    notificationException,
                    "Unmatched scan job {JobExternalId} became {Status}, but the page could not be told",
                    change.JobExternalId,
                    change.Status);
            }
        }
    }
}
