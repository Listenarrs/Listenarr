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
namespace Listenarr.Tests.Common;

/// <summary>
/// Completes an unmatched scan job the way the queue does, under the job's lock and field by
/// field, and holds it half done (Completed, its results not written yet) on its own thread until
/// <see cref="FinishAsync"/>: a reader can be shown to wait for the update instead of seeing half.
/// </summary>
internal sealed class HalfDoneUpdate : IDisposable
{
    private readonly TaskCompletionSource _started = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly ManualResetEventSlim _release = new();
    private readonly Task _update;

    public HalfDoneUpdate(UnmatchedScanJob job, Action finish)
    {
        _update = Task.Factory.StartNew(
            () =>
            {
                lock (job)
                {
                    job.CompletedAt = DateTime.UtcNow;
                    job.Status = UnmatchedScanStatus.Completed;
                    _started.SetResult();
                    _release.Wait(TimeSpan.FromSeconds(30));
                    finish();
                }
            },
            CancellationToken.None,
            TaskCreationOptions.LongRunning,
            TaskScheduler.Default);
    }

    /// <summary>The job is locked, its status written and its results not yet.</summary>
    public Task Started => _started.Task;

    public async Task FinishAsync()
    {
        _release.Set();
        await _update.WaitAsync(TimeSpan.FromSeconds(5));
    }

    public void Dispose()
    {
        _release.Set();
        _release.Dispose();
    }
}
