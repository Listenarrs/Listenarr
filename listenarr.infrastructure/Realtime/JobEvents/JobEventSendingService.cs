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
using Listenarr.Application.Realtime.JobEvents;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Realtime.JobEvents
{
    // The one consumer of the job event queue: it sends the events one by one in id order. A failed send
    // is retried with the same id; when the retries fail the event is logged and dropped (it stays in the
    // replay buffer, so a tab that missed it catches up). Once an event is sent, the observers of its job
    // type record it (the unmatched scan queue keeps it as the scan's latest event id)
    public sealed class JobEventSendingService(
        JobEventQueue queue,
        IJobEventSender sender,
        IEnumerable<IJobEventSentObserver> observers,
        ILogger<JobEventSendingService> logger,
        JobEventLimits? limits = null,
        TimeProvider? clock = null) : BackgroundService
    {
        private readonly JobEventLimits _limits = limits ?? new JobEventLimits();
        private readonly TimeProvider _clock = clock ?? TimeProvider.System;

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            try
            {
                while (true)
                {
                    var jobEvent = await queue.DequeueAsync(stoppingToken);
                    if (await TrySendAsync(jobEvent, stoppingToken)) NotifyObservers(jobEvent);
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                // Stopped: what is still pending is lost with the process, and tabs resync after a restart
            }
        }

        private async Task<bool> TrySendAsync(JobEvent jobEvent, CancellationToken stoppingToken)
        {
            for (var attempt = 1; attempt <= _limits.SendAttempts; attempt++)
            {
                try
                {
                    await SendWithinTimeoutAsync(jobEvent, stoppingToken);
                    return true;
                }
                catch (Exception sendException) when (
                    sendException is OperationCanceledException
                        ? !stoppingToken.IsCancellationRequested
                        : WorkerExceptionClassifier.IsNonFatal(sendException))
                {
                    logger.LogWarning(
                        sendException,
                        "Sending job event {EventId} ({EventName}) failed, attempt {Attempt} of {Attempts}",
                        jobEvent.EventId,
                        jobEvent.EventName,
                        attempt,
                        _limits.SendAttempts);
                    if (attempt < _limits.SendAttempts) await Task.Delay(_limits.SendRetryDelay, _clock, stoppingToken);
                }
            }

            logger.LogError(
                "Job event {EventId} ({EventName}) was dropped after {Attempts} failed sends; a tab that missed it catches up from the replay buffer",
                jobEvent.EventId,
                jobEvent.EventName,
                _limits.SendAttempts);
            return false;
        }

        // A send that does not finish in time is a failed attempt (retried, then dropped): one stuck connection must not
        // stall the events of every type behind it. The sender is told to stop; one that ignores its token is
        // left behind (and its late failure observed), since the loop must not wait for it
        private async Task SendWithinTimeoutAsync(JobEvent jobEvent, CancellationToken stoppingToken)
        {
            using var attemptLimit = new CancellationTokenSource(_limits.SendTimeout, _clock);
            using var attemptToken = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken, attemptLimit.Token);
            var send = sender.SendAsync(jobEvent, attemptToken.Token);
            _ = send.ContinueWith(
                abandoned => _ = abandoned.Exception,
                CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
                TaskScheduler.Default);
            await send.WaitAsync(attemptToken.Token);
        }

        private void NotifyObservers(JobEvent jobEvent)
        {
            foreach (var observer in observers.Where(observer => observer.JobType == jobEvent.JobType))
            {
                try
                {
                    observer.OnSent(jobEvent);
                }
                catch (Exception observerException) when (WorkerExceptionClassifier.IsNonFatal(observerException))
                {
                    logger.LogError(
                        observerException,
                        "Recording the sent job event {EventId} failed",
                        jobEvent.EventId);
                }
            }
        }
    }
}
