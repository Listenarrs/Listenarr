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
    // What the pages are told of a job's changes they can't see coming: it was made (Queued), taken by
    // the worker (Processing), replaced by a newer scan of its folder, or its hour ended. The queue hands
    // the change over as it makes it, and nothing is published under its locks: the announcer reads it here
    public partial class UnmatchedScanBackgroundService
    {
        // The event the pages follow a scan with, from its start to the server dropping it (the front
        // subscribes to this name)
        internal const string JobChangedEvent = "UnmatchedScanJobChanged";

        private async Task AnnounceChangesAsync(CancellationToken stoppingToken)
        {
            try
            {
                await foreach (var change in queue.Changes.ReadAllAsync(stoppingToken))
                    await PublishChangeAsync(change, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Stopped: nothing left to announce
            }
        }

        // An expiry is announced when its hour is up, not when a request next reaches the queue: nobody
        // may ask, while a page is showing the job as done. One loop for the life of the process: a purge
        // that fails is logged and the timer rests, then tries again, since it would otherwise stop
        // announcing expiries until a restart. The two other announcers need no such loop: their bodies catch
        // what a single item throws
        private async Task PurgeAtExpiryAsync(CancellationToken stoppingToken)
        {
            try
            {
                while (true)
                {
                    try
                    {
                        await queue.PurgeWhenDueAsync(stoppingToken);
                    }
                    catch (Exception purgeException) when (
                        purgeException is not OperationCanceledException
                        && WorkerExceptionClassifier.IsNonFatal(purgeException))
                    {
                        logger.LogError(purgeException, "The unmatched scan expiry timer failed; it tries again shortly");
                        // The failing job may still be held and due, so the next purge would not wait
                        // by itself: rest first
                        await Task.Delay(PurgeFailureBackoff, clock ?? TimeProvider.System, stoppingToken);
                    }
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Stopped: nothing left to purge
            }
        }

        // Only the keys the change sets (a key set to null would reach the page as null, not as absent):
        // replacedBy for a replaced job, rootFolderPath and startedAt for a start, blockedBy for a start
        // queued behind another scan. blockedBy has the shape of the start answer's
        private static Dictionary<string, object> ToNotification(UnmatchedScanJobChange change)
        {
            var notification = new Dictionary<string, object>
            {
                ["jobExternalId"] = change.JobExternalId,
                ["status"] = change.Status
            };
            if (change.ReplacedBy is { } replacedBy) notification["replacedBy"] = replacedBy;
            if (change.RootFolderPath is { } rootFolderPath) notification["rootFolderPath"] = rootFolderPath;
            if (change.StartedAt is { } startedAt) notification["startedAt"] = startedAt;
            if (change.BlockedBy is { } blockedBy)
                notification["blockedBy"] = new { rootFolderPath = blockedBy.RootFolderPath, startedAt = blockedBy.StartedAt };
            return notification;
        }

        private async Task PublishChangeAsync(UnmatchedScanJobChange change, CancellationToken stoppingToken)
        {
            try
            {
                await hubContext.Clients.All.SendAsync(JobChangedEvent, ToNotification(change), stoppingToken);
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
