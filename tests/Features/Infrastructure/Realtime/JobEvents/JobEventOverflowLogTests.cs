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
using Listenarr.Infrastructure.Realtime.JobEvents;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Realtime.JobEvents;

// What the log tells when the sending queue overflows: which events were dropped, written without holding the queue's lock
[Trait("Name", "JobEventOverflowLogTests")]
[Trait("Category", "Realtime")]
public sealed class JobEventOverflowLogTests : BaseTests
{
    private const string UnmatchedScan = JobEventTypes.UnmatchedScan;
    private const int PendingLimit = 2;
    private static readonly TimeSpan LockProbeWait = TimeSpan.FromSeconds(2);

    [Fact]
    public void Enqueue_PastThePendingLimit_WarnsWithTheFirstAndLastDroppedEventIds()
    {
        var logger = new ProbingLogger();
        var queue = new JobEventQueue(logger, new JobEventLimits { PendingPerType = PendingLimit });
        var queued = Enumerable.Range(0, PendingLimit + 1)
            .Select(_ => queue.Enqueue(UnmatchedScan, "UnmatchedScanJobChanged", Guid.NewGuid(), null, new Dictionary<string, object?>()))
            .ToList();

        var warning = Assert.Single(logger.Warnings);
        Assert.Contains(queued[0].EventId.ToString(), warning);
        Assert.Contains(queued[^1].EventId.ToString(), warning);
    }

    // A logger that blocks, or logs to a slow sink, must not hold every producer behind the queue's lock: another
    // thread asking the queue for its latest id while the warning is written must be answered
    [Fact]
    public void Enqueue_PastThePendingLimit_WritesTheWarningOutsideTheQueuesLock()
    {
        var logger = new ProbingLogger();
        var queue = new JobEventQueue(logger, new JobEventLimits { PendingPerType = PendingLimit });
        logger.Probe = () => Task.Run(() => queue.LatestEventId(UnmatchedScan)).Wait(LockProbeWait);

        for (var queued = 0; queued <= PendingLimit; queued++)
            queue.Enqueue(UnmatchedScan, "UnmatchedScanJobChanged", Guid.NewGuid(), null, new Dictionary<string, object?>());

        Assert.True(logger.ProbeAnswered, "The queue's lock was held while the warning was written");
    }

    private sealed class ProbingLogger : ILogger<JobEventQueue>
    {
        public List<string> Warnings { get; } = [];
        public Func<bool>? Probe { get; set; }
        public bool ProbeAnswered { get; private set; }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (logLevel != LogLevel.Warning) return;
            Warnings.Add(formatter(state, exception));
            if (Probe != null) ProbeAnswered = Probe();
        }
    }
}
