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
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Infrastructure.Realtime.JobEvents;

// The ids and the sending queue: producers only enqueue, an event gets its id at that moment, and a
// producer never waits on a send
[Trait("Name", "JobEventQueueTests")]
[Trait("Category", "Realtime")]
public sealed class JobEventQueueTests : BaseTests
{
    private const string UnmatchedScan = JobEventTypes.UnmatchedScan;
    private const string OtherType = "OtherJobType";
    private const string ChangedEvent = "UnmatchedScanJobChanged";
    private const int ConcurrentProducers = 8;
    private const int EventsPerProducer = 250;
    private static readonly TimeSpan WaitLimit = TimeSpan.FromSeconds(5);

    [Fact]
    public void BootTimestamp_IsTheProcessStartTimeInMilliseconds_FixedForItsLife()
    {
        var clock = new MovableClock();
        var queue = CreateQueue(clock: clock);
        var startedAt = clock.GetUtcNow().ToUnixTimeMilliseconds();

        clock.Advance(TimeSpan.FromHours(3));
        var first = Enqueue(queue);

        Assert.Equal(startedAt, queue.BootTimestamp);
        Assert.Equal(startedAt, first.EventId.BootTimestamp);
    }

    [Fact]
    public void Enqueue_EventsOfOneType_StartAtZeroAndCountUpByOne()
    {
        var queue = CreateQueue();

        var counts = Enumerable.Range(0, 4).Select(_ => Enqueue(queue).EventId.Count).ToList();

        Assert.Equal(new long[] { 0, 1, 2, 3 }, counts);
    }

    [Fact]
    public void Enqueue_EachTypeCountsOnItsOwn()
    {
        var queue = CreateQueue();
        Enqueue(queue);
        Enqueue(queue);

        var otherTypeFirst = Enqueue(queue, OtherType);

        Assert.Equal(0, otherTypeFirst.EventId.Count);
        Assert.Equal(2, Enqueue(queue).EventId.Count);
    }

    [Fact]
    public async Task Enqueue_ConcurrentProducers_GetConsecutiveStrictlyIncreasingIds_AndTheyAreSentInThatOrder()
    {
        var limits = new JobEventLimits { PendingPerType = ConcurrentProducers * EventsPerProducer };
        var queue = CreateQueue(limits);

        await Task.WhenAll(Enumerable.Range(0, ConcurrentProducers).Select(_ => Task.Run(() =>
        {
            for (var sent = 0; sent < EventsPerProducer; sent++) Enqueue(queue);
        })));

        var dequeued = new List<long>();
        for (var taken = 0; taken < ConcurrentProducers * EventsPerProducer; taken++)
            dequeued.Add((await queue.DequeueAsync(Cancellation())).EventId.Count);
        Assert.Equal(Enumerable.Range(0, ConcurrentProducers * EventsPerProducer).Select(count => (long)count), dequeued);
    }

    [Fact]
    public async Task DequeueAsync_WaitsForAnEvent_AndAProducerNeverWaitsForIt()
    {
        var queue = CreateQueue();
        var waiting = queue.DequeueAsync(Cancellation()).AsTask();
        Assert.False(waiting.IsCompleted);

        var enqueued = Enqueue(queue);

        Assert.Equal(enqueued, await waiting.WaitAsync(WaitLimit));
    }

    [Fact]
    public void LatestEventId_IsNullWhileTheTypeHasNone_ThenTheLastQueuedWhateverTheJob()
    {
        var queue = CreateQueue();
        Assert.Null(queue.LatestEventId(UnmatchedScan));

        Enqueue(queue, jobExternalId: Guid.NewGuid());
        var last = Enqueue(queue, jobExternalId: Guid.NewGuid());

        Assert.Equal(last.EventId, queue.LatestEventId(UnmatchedScan));
        Assert.Null(queue.LatestEventId(OtherType));
    }

    [Fact]
    public async Task Enqueue_AFullQueue_DropsTheTypesPendingEvents_AndQueuesOneOverflowWithTheNextId()
    {
        const int pendingLimit = 3;
        var queue = CreateQueue(new JobEventLimits { PendingPerType = pendingLimit });
        var dropped = Enumerable.Range(0, pendingLimit).Select(_ => Enqueue(queue)).ToList();

        var overflowing = Enqueue(queue);

        var overflow = await queue.DequeueAsync(Cancellation());
        Assert.Equal(JobEventNames.Overflow, overflow.EventName);
        Assert.Equal(UnmatchedScan, overflow.JobType);
        Assert.Equal(UnmatchedScan, overflow.Payload["jobType"]);
        Assert.Null(overflow.JobExternalId);
        Assert.Equal(overflowing.EventId.Count + 1, overflow.EventId.Count);
        Assert.Equal(overflow.EventId, queue.LatestEventId(UnmatchedScan));
        // Nothing else is pending: the dropped ones are not sent late
        using var nothingMore = new CancellationTokenSource(TimeSpan.FromMilliseconds(100));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
            await queue.DequeueAsync(nothingMore.Token));
        // Marked lost in the replay buffer: a tab asking for them resyncs instead of catching up
        var askedForTheDropped = queue.Replay(
            UnmatchedScan,
            [new JobEventReplayRange(dropped[0].EventId.ToString(), overflow.EventId.ToString())]);
        Assert.Equal(JobEventReplayError.EventsUnavailable, askedForTheDropped.ErrorCode);
    }

    [Fact]
    public async Task Enqueue_AFullQueueOfOneType_LeavesTheOtherTypesPendingEventsAlone()
    {
        const int pendingLimit = 2;
        var queue = CreateQueue(new JobEventLimits { PendingPerType = pendingLimit });
        var otherType = Enqueue(queue, OtherType);
        for (var queued = 0; queued <= pendingLimit; queued++) Enqueue(queue);

        Assert.Equal(otherType, await queue.DequeueAsync(Cancellation()));
        Assert.Equal(JobEventNames.Overflow, (await queue.DequeueAsync(Cancellation())).EventName);
    }

    [Fact]
    public async Task Enqueue_AfterAnOverflow_TheTypeQueuesAgain_WithIdsThatAreNeverReused()
    {
        const int pendingLimit = 2;
        var queue = CreateQueue(new JobEventLimits { PendingPerType = pendingLimit });
        for (var queued = 0; queued <= pendingLimit; queued++) Enqueue(queue);
        var overflow = await queue.DequeueAsync(Cancellation());

        var next = Enqueue(queue);

        Assert.Equal(overflow.EventId.Count + 1, next.EventId.Count);
        Assert.Equal(next, await queue.DequeueAsync(Cancellation()));
    }

    private static JobEventQueue CreateQueue(JobEventLimits? limits = null, TimeProvider? clock = null) =>
        new(NullLogger<JobEventQueue>.Instance, limits ?? new JobEventLimits(), clock);

    private static JobEvent Enqueue(JobEventQueue queue, string jobType = UnmatchedScan, Guid? jobExternalId = null) =>
        queue.Enqueue(
            jobType,
            ChangedEvent,
            jobExternalId ?? Guid.NewGuid(),
            null,
            new Dictionary<string, object?> { ["status"] = "Queued" });

    private static CancellationToken Cancellation() => new CancellationTokenSource(WaitLimit).Token;
}
