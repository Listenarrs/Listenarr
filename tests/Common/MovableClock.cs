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

    public override DateTimeOffset GetUtcNow()
    {
        lock (_gate) return _now;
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
