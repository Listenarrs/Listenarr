namespace Listenarr.Tests.Common;

/// <summary>
/// Looks at another thread's state, so a test proves a thread is blocked (on a lock) by observing it
/// instead of sleeping for a while and hoping.
/// </summary>
internal static class ThreadObservation
{
    private static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(5);

    /// <summary>Returns once the thread waits (on a lock, a wait handle, a sleep); fails past the timeout.</summary>
    public static async Task WaitUntilBlockedAsync(Thread thread, string what, TimeSpan? timeout = null)
    {
        var deadline = DateTime.UtcNow + (timeout ?? DefaultTimeout);
        while (!thread.ThreadState.HasFlag(ThreadState.WaitSleepJoin))
        {
            Assert.True(DateTime.UtcNow < deadline, $"{what} never blocked.");
            await Task.Delay(1);
        }
    }
}
