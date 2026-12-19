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
/// Looks at another thread's state, so a test proves a thread is blocked (on a lock) by observing it
/// instead of sleeping for a while and hoping.
/// </summary>
internal static class ThreadObservation
{
    private static readonly TimeSpan DefaultTimeout = TimeSpan.FromSeconds(5);

    /// <summary>
    /// Returns once the thread waits (WaitSleepJoin); fails past the timeout. That state says the thread
    /// waits on something (a lock, a handle, a sleep), not which: a test that needs the proof that it is
    /// a given lock asserts the outcome that lock guarantees as well. (The process-wide lock contention
    /// count was tried as a second signal: under the full suite on a runner it did not rise in time.)
    /// </summary>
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
