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
using Listenarr.Tests.Common;
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Infrastructure.Realtime.JobEvents;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Infrastructure.Realtime.JobEvents;

// The one consumer: it sends the queued events one by one in id order, retries a failed send with the same id,
// drops it (logged) when the retries fail, and records each sent event as its scan's latest
[Trait("Name", "JobEventSendingServiceTests")]
[Trait("Category", "BackgroundWorkers")]
public sealed class JobEventSendingServiceTests : BaseTests
{
    private const string UnmatchedScan = JobEventTypes.UnmatchedScan;
    private const int SendAttempts = 3;
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);
    private static readonly JobEventLimits FastRetries = new() { SendAttempts = SendAttempts, SendRetryDelay = TimeSpan.Zero };

    [Fact]
    public async Task Sending_SendsTheEventsOneAtATime_InEventIdOrder()
    {
        var queue = CreateQueue();
        var sender = new RecordingSender();
        var firstGate = new TaskCompletionSource();
        sender.Before = async jobEvent =>
        {
            if (jobEvent.EventId.Count == 0) await firstGate.Task;
        };
        var first = Enqueue(queue);
        var second = Enqueue(queue);
        var third = Enqueue(queue);
        await using var running = await StartAsync(queue, sender);

        await sender.WaitForStartedAsync(1);
        // The first is still being sent: the second must not have started
        Assert.Equal([first], sender.Started);
        firstGate.SetResult();
        await sender.WaitForSentAsync(3);

        Assert.Equal([first, second, third], sender.Sent);
        Assert.Equal(1, sender.MostAtOnce);
    }

    [Fact]
    public async Task Sending_AFailedSend_IsRetriedWithTheSameId_AndRecordedOnceWhenItGoesThrough()
    {
        var queue = CreateQueue();
        var sender = new RecordingSender { FailTheFirst = SendAttempts - 1 };
        var observer = new RecordingObserver();
        var only = Enqueue(queue);
        await using var running = await StartAsync(queue, sender, observer);

        await observer.WaitForCountAsync(1);

        Assert.Equal(SendAttempts, sender.Started.Count);
        Assert.All(sender.Started, attempt => Assert.Equal(only.EventId, attempt.EventId));
        Assert.Equal([only], observer.Recorded);
    }

    [Fact]
    public async Task Sending_AnEventThatKeepsFailing_IsDroppedAfterItsRetries_WithoutReusingItsId_AndTheNextOneIsSent()
    {
        var queue = CreateQueue();
        var sender = new RecordingSender { AlwaysFailFor = 0 };
        var observer = new RecordingObserver();
        var lost = Enqueue(queue);
        var next = Enqueue(queue);
        await using var running = await StartAsync(queue, sender, observer);

        await observer.WaitForCountAsync(1);

        Assert.Equal(SendAttempts, sender.Started.Count(attempt => attempt.EventId == lost.EventId));
        // Not recorded as its scan's latest: it never reached anybody
        Assert.Equal([next], observer.Recorded);
        // Still in the replay buffer, so a tab that missed it catches up
        var replayed = queue.Replay(UnmatchedScan, [new JobEventReplayRange(lost.EventId.ToString(), null)]);
        Assert.Equal([next], replayed.Events);
        // The id is gone for good: the next event queued gets the one after
        Assert.Equal(next.EventId.Count + 1, Enqueue(queue).EventId.Count);
    }

    [Fact]
    public async Task Sending_AnObserverThatThrows_IsLogged_AndTheLoopGoesOn()
    {
        var queue = CreateQueue();
        var sender = new RecordingSender();
        var observer = new RecordingObserver { ThrowOnFirst = true };
        Enqueue(queue);
        var second = Enqueue(queue);
        await using var running = await StartAsync(queue, sender, observer);

        await observer.WaitForCountAsync(2);

        Assert.Equal(second, observer.Recorded[^1]);
    }

    [Fact]
    public async Task Sending_AnObserverOfAnotherJobType_IsNotToldOfTheEvent()
    {
        var queue = CreateQueue();
        var sender = new RecordingSender();
        var theTypeObserver = new RecordingObserver();
        var otherObserver = new RecordingObserver { JobType = "OtherJobType" };
        Enqueue(queue);
        await using var running = await StartAsync(queue, sender, theTypeObserver, otherObserver);

        await theTypeObserver.WaitForCountAsync(1);
        await sender.WaitForSentAsync(1);

        Assert.Empty(otherObserver.Recorded);
    }

    private static JobEventQueue CreateQueue() =>
        new(NullLogger<JobEventQueue>.Instance, new JobEventLimits());

    private static JobEvent Enqueue(JobEventQueue queue) =>
        queue.Enqueue(
            UnmatchedScan,
            "UnmatchedScanJobChanged",
            Guid.NewGuid(),
            null,
            new Dictionary<string, object?>());

    private static async Task<RunningService> StartAsync(
        JobEventQueue queue,
        IJobEventSender sender,
        params IJobEventSentObserver[] observers)
    {
        var service = new JobEventSendingService(
            queue,
            sender,
            observers,
            NullLogger<JobEventSendingService>.Instance,
            FastRetries);
        await service.StartAsync(CancellationToken.None);
        return new RunningService(service);
    }

    private sealed class RunningService(JobEventSendingService service) : IAsyncDisposable
    {
        public async ValueTask DisposeAsync() => await service.StopAsync(CancellationToken.None);
    }

    private sealed class RecordingSender : IJobEventSender
    {
        private readonly object _gate = new();
        private int _running;
        private int _failuresLeft;
        public List<JobEvent> Started { get; } = [];
        public List<JobEvent> Sent { get; } = [];
        public int MostAtOnce { get; private set; }
        public Func<JobEvent, Task>? Before { get; set; }
        public int FailTheFirst { set => _failuresLeft = value; }
        public long? AlwaysFailFor { get; set; }

        public async Task SendAsync(JobEvent jobEvent, CancellationToken cancellationToken)
        {
            lock (_gate)
            {
                Started.Add(jobEvent);
                _running++;
                MostAtOnce = Math.Max(MostAtOnce, _running);
            }

            try
            {
                if (Before != null) await Before(jobEvent);
                lock (_gate)
                {
                    if (AlwaysFailFor == jobEvent.EventId.Count) throw new InvalidOperationException("The hub is down.");
                    if (_failuresLeft > 0)
                    {
                        _failuresLeft--;
                        throw new InvalidOperationException("The hub is down.");
                    }

                    Sent.Add(jobEvent);
                }
            }
            finally
            {
                lock (_gate) _running--;
            }
        }

        public Task WaitForStartedAsync(int count) => WaitAsync(() => Started.Count >= count);

        public Task WaitForSentAsync(int count) => WaitAsync(() => Sent.Count >= count);

        private async Task WaitAsync(Func<bool> condition)
        {
            using var limit = new CancellationTokenSource(WaitLimit);
            while (true)
            {
                lock (_gate)
                {
                    if (condition()) return;
                }

                await Task.Delay(5, limit.Token);
            }
        }
    }

    private sealed class RecordingObserver : IJobEventSentObserver
    {
        private readonly object _gate = new();
        public string JobType { get; set; } = UnmatchedScan;
        public List<JobEvent> Recorded { get; } = [];
        public bool ThrowOnFirst { get; set; }

        public void OnSent(JobEvent jobEvent)
        {
            lock (_gate)
            {
                Recorded.Add(jobEvent);
                if (ThrowOnFirst && Recorded.Count == 1) throw new InvalidOperationException("The record is unavailable.");
            }
        }

        public async Task WaitForCountAsync(int count)
        {
            using var limit = new CancellationTokenSource(WaitLimit);
            while (true)
            {
                lock (_gate)
                {
                    if (Recorded.Count >= count) return;
                }

                await Task.Delay(5, limit.Token);
            }
        }
    }
}
