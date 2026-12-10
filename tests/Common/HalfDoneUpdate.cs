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
