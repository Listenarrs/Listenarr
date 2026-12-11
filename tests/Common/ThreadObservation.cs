namespace Listenarr.Tests.Common;

/// <summary>
/// Looks at another thread's state, so a test proves a thread is blocked (on a lock) by observing it
/// instead of sleeping for a while and hoping.
/// </summary>
internal static class ThreadObservation
{
    private static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(5);

    /// <summary>
    /// Returns once the thread waits AND a monitor lock was contended since <paramref name="contentionCountBefore"/>
    /// (read with <see cref="Monitor.LockContentionCount"/> before the thread started); fails past the timeout.
    /// WaitSleepJoin alone only says the thread waits on something (a lock, a handle, a sleep). The contention
    /// count says a lock was contended, but it is process-wide, not per lock: a test running in parallel can
    /// raise it too, so this narrows what the thread waits on without proving which lock. A test that
    /// needs the proof asserts the outcome the lock guarantees as well.
    /// </summary>
    public static async Task WaitUntilBlockedOnALockAsync(
        Thread thread,
        long contentionCountBefore,
        string what,
        TimeSpan? timeout = null)
    {
        var deadline = DateTime.UtcNow + (timeout ?? DefaultTimeout);
        while (!(thread.ThreadState.HasFlag(ThreadState.WaitSleepJoin)
            && Monitor.LockContentionCount > contentionCountBefore))
        {
            Assert.True(DateTime.UtcNow < deadline, $"{what} never blocked.");
            await Task.Delay(1);
        }
    }
}
