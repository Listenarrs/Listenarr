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
namespace Listenarr.Application.Audiobooks.Jobs
{
    // The timer of the retention: the purge no longer waits for a request to run
    public partial class UnmatchedScanQueueService
    {
        // Replaced at every end: a wait that read the held jobs before an end is woken by that end's
        // signal, so the new target (this end's expiresAt) is never missed. Run continuations
        // asynchronously: an end signals under the job's lock
        private TaskCompletionSource _jobEnded = NewJobEndedSignal();

        private static TaskCompletionSource NewJobEndedSignal() =>
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        // Called right after a job gets its end time, under the job's lock
        private void SignalJobEnded() => Interlocked.Exchange(ref _jobEnded, NewJobEndedSignal()).TrySetResult();

        public async Task PurgeWhenDueAsync(CancellationToken cancellationToken)
        {
            while (true)
            {
                // Taken before the held jobs are read: an end after that read signals this one
                var jobEnded = _jobEnded.Task;
                if (NextExpiresAt() is not { } expiresAt)
                {
                    await jobEnded.WaitAsync(cancellationToken);
                    continue;
                }

                var wait = expiresAt - UtcNow;
                if (wait > TimeSpan.Zero)
                {
                    using var delayStop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    var elapsed = Task.Delay(wait, _clock, delayStop.Token);
                    var first = await Task.WhenAny(jobEnded, elapsed);
                    // Whichever came first, the timer of the other is released
                    await delayStop.CancelAsync();
                    cancellationToken.ThrowIfCancellationRequested();
                    if (first == jobEnded) continue;
                }

                PurgeExpired();
                return;
            }
        }

        // The earliest expiresAt among the held jobs: an active job has none
        private DateTime? NextExpiresAt()
        {
            DateTime? next = null;
            foreach (var unmatchedScanJob in _jobs.Values)
            {
                lock (unmatchedScanJob)
                {
                    if (unmatchedScanJob.ExpiresAt is { } expiresAt && (next == null || expiresAt < next)) next = expiresAt;
                }
            }

            return next;
        }
    }
}
