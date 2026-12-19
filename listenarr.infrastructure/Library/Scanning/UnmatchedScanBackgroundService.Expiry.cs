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
    // The expiry timer: a job's hour is over when the clock says so, not when a request next reaches the queue
    public partial class UnmatchedScanBackgroundService
    {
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
    }
}
