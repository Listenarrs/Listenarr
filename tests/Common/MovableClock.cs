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
/// A clock the test moves, so an hour passes without waiting. Its timers (Task.Delay with this clock)
/// fire when a move reaches them, never by themselves: a wait on it ends exactly when the test says.
/// </summary>
internal sealed class MovableClock : TimeProvider
{
    private readonly object _gate = new();
    private readonly List<MovableTimer> _timers = [];
    private DateTimeOffset _now = DateTimeOffset.UtcNow;
    // Replaced at every timer made, so a test can wait for one without polling
    private TaskCompletionSource _timerMade = NewTimerMadeSignal();

    private static TaskCompletionSource NewTimerMadeSignal() =>
        new(TaskCreationOptions.RunContinuationsAsynchronously);

    public override DateTimeOffset GetUtcNow()
    {
        lock (_gate) return _now;
    }

    /// <summary>
    /// Completes once the given number of timers wait on this clock. A wait that reads the clock and then
    /// makes its timer on another thread is not armed yet when the code that woke it returns: a move
    /// made before it is armed is not seen by that timer, so a test moves the clock only after this.
    /// </summary>
    public async Task WaitForPendingTimersAsync(int count, CancellationToken cancellationToken)
    {
        while (true)
        {
            Task made;
            lock (_gate)
            {
                if (_timers.Count >= count) return;
                made = _timerMade.Task;
            }

            await made.WaitAsync(cancellationToken);
        }
    }

    public void Advance(TimeSpan duration)
    {
        List<MovableTimer> due;
        lock (_gate)
        {
            _now += duration;
            due = _timers.Where(timer => timer.DueAt <= _now).ToList();
            foreach (var timer in due) _timers.Remove(timer);
        }

        // Outside the lock: a callback may read the clock or start another timer
        foreach (var timer in due) timer.Fire();
    }

    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
    {
        // Only the one-shot timers a delay makes: a periodic one would need a rule for a move that
        // spans several periods, which no test needs
        if (period != Timeout.InfiniteTimeSpan)
            throw new NotSupportedException("The movable clock only has one-shot timers.");
        var timer = new MovableTimer(this, callback, state);
        timer.Change(dueTime, period);
        return timer;
    }

    private sealed class MovableTimer(MovableClock clock, TimerCallback callback, object? state) : ITimer
    {
        public DateTimeOffset DueAt { get; private set; } = DateTimeOffset.MaxValue;

        public bool Change(TimeSpan dueTime, TimeSpan period)
        {
            lock (clock._gate)
            {
                clock._timers.Remove(this);
                if (dueTime == Timeout.InfiniteTimeSpan) return true;
                DueAt = clock._now + dueTime;
                clock._timers.Add(this);
                Interlocked.Exchange(ref clock._timerMade, NewTimerMadeSignal()).TrySetResult();
            }

            return true;
        }

        public void Fire() => callback(state);

        public void Dispose()
        {
            lock (clock._gate) clock._timers.Remove(this);
        }

        public ValueTask DisposeAsync()
        {
            Dispose();
            return ValueTask.CompletedTask;
        }
    }
}
