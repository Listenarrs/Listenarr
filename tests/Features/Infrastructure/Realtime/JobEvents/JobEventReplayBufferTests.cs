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

// The replay buffer: the last events of each type, each added when it is queued (so an event whose send
// failed can still be fetched), and the refusals a tab answers by resyncing
[Trait("Name", "JobEventReplayBufferTests")]
[Trait("Category", "Realtime")]
public sealed class JobEventReplayBufferTests : BaseTests
{
    private const string UnmatchedScan = JobEventTypes.UnmatchedScan;
    private const int RoomForEverything = 1000;

    [Fact]
    public void Replay_ARange_ReturnsTheEventsStrictlyBetweenAfterAndUntil()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 6);

        var replayed = queue.Replay(UnmatchedScan, [Range(events[1], events[5])]);

        Assert.Null(replayed.ErrorCode);
        Assert.Equal(events.Skip(2).Take(3), replayed.Events);
    }

    [Fact]
    public void Replay_SeveralRangesAndAnOpenLastOne_AnswerInOneListInEventIdOrder()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 10);

        var replayed = queue.Replay(
            UnmatchedScan,
            [Range(events[0], events[3]), Range(events[5], events[7]), Range(events[8], null)]);

        Assert.Null(replayed.ErrorCode);
        Assert.Equal(
            new[] { events[1], events[2], events[6], events[9] },
            replayed.Events);
    }

    [Fact]
    public async Task Replay_AnEventWhoseSendFailed_IsStillReturned()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 3);
        // Taken by the sender, which then dropped it after its retries: it was in the buffer from the start
        await queue.DequeueAsync(CancellationToken.None);
        await queue.DequeueAsync(CancellationToken.None);

        var replayed = queue.Replay(UnmatchedScan, [Range(events[0], null)]);

        Assert.Equal(events.Skip(1), replayed.Events);
    }

    [Fact]
    public void Replay_AnOpenRangeAtTheLatestEvent_IsEmptyAndNotAnError()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 3);

        var replayed = queue.Replay(UnmatchedScan, [Range(events[2], null)]);

        Assert.Null(replayed.ErrorCode);
        Assert.Empty(replayed.Events);
    }

    [Fact]
    public void Replay_MoreEventsThanTheReplayLimit_IsRefusedWithNoEvent_ForAClosedRangeAndAnOpenOne()
    {
        const int replayLimit = 3;
        var queue = CreateQueue(new JobEventLimits { EventReplayLimit = replayLimit, PendingPerType = RoomForEverything });
        var events = Fill(queue, 10);

        var closed = queue.Replay(UnmatchedScan, [Range(events[0], events[5])]);
        var open = queue.Replay(UnmatchedScan, [Range(events[2], null)]);
        var splitAcrossRanges = queue.Replay(UnmatchedScan, [Range(events[0], events[3]), Range(events[5], events[8])]);

        Assert.All(
            new[] { closed, open, splitAcrossRanges },
            refused =>
            {
                Assert.Equal(JobEventReplayError.ReplayLimitExceeded, refused.ErrorCode);
                Assert.Empty(refused.Events);
            });
    }

    [Fact]
    public void Replay_ExactlyTheReplayLimit_IsAnswered()
    {
        const int replayLimit = 3;
        var queue = CreateQueue(new JobEventLimits { EventReplayLimit = replayLimit, PendingPerType = RoomForEverything });
        var events = Fill(queue, 6);

        var replayed = queue.Replay(UnmatchedScan, [Range(events[1], events[5])]);

        Assert.Null(replayed.ErrorCode);
        Assert.Equal(replayLimit, replayed.Events.Count);
    }

    [Fact]
    public void Replay_MoreRangesThanTheGuard_IsRefusedAsTooMany()
    {
        const int maxRanges = 2;
        var queue = CreateQueue(new JobEventLimits { MaxReplayRanges = maxRanges });
        var events = Fill(queue, 9);

        var replayed = queue.Replay(
            UnmatchedScan,
            [Range(events[0], events[2]), Range(events[3], events[5]), Range(events[6], events[8])]);

        Assert.Equal(JobEventReplayError.ReplayLimitExceeded, replayed.ErrorCode);
        Assert.Empty(replayed.Events);
    }

    [Fact]
    public void Replay_ARangeThatStartsBeforeTheOldestEventStillInTheBuffer_IsUnavailable()
    {
        const int bufferSize = 4;
        var queue = CreateQueue(new JobEventLimits { ReplayBufferSize = bufferSize, PendingPerType = RoomForEverything });
        var events = Fill(queue, 8);

        // The buffer holds counts 4..7: asking after count 2 needs count 3, which is gone
        var tooOld = queue.Replay(UnmatchedScan, [Range(events[2], null)]);
        // After count 3 needs count 4, the oldest held
        var justEnough = queue.Replay(UnmatchedScan, [Range(events[3], null)]);

        Assert.Equal(JobEventReplayError.EventsUnavailable, tooOld.ErrorCode);
        Assert.Empty(tooOld.Events);
        Assert.Null(justEnough.ErrorCode);
        Assert.Equal(events.Skip(4), justEnough.Events);
    }

    [Fact]
    public void Replay_ARangeAfterAnotherBoot_IsABootMismatch()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 3);
        var fromAnotherBoot = new JobEventReplayRange(
            new JobEventId(queue.BootTimestamp - 1, events[0].EventId.Count).ToString(),
            null);

        var replayed = queue.Replay(UnmatchedScan, [fromAnotherBoot]);

        Assert.Equal(JobEventReplayError.BootMismatch, replayed.ErrorCode);
        Assert.Empty(replayed.Events);
    }

    [Fact]
    public void Replay_AMalformedIdOrAnUntilNotAfterAfter_IsInvalidRanges()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 5);

        var malformed = queue.Replay(UnmatchedScan, [new JobEventReplayRange("not-an-id", null)]);
        var malformedUntil = queue.Replay(UnmatchedScan, [new JobEventReplayRange(events[0].EventId.ToString(), "nope")]);
        var equal = queue.Replay(UnmatchedScan, [Range(events[2], events[2])]);
        var backwards = queue.Replay(UnmatchedScan, [Range(events[3], events[1])]);
        var noRange = queue.Replay(UnmatchedScan, []);
        // Past the latest event: the tab can't have received it
        var untilTheFuture = queue.Replay(
            UnmatchedScan,
            [new JobEventReplayRange(events[0].EventId.ToString(), new JobEventId(queue.BootTimestamp, 99).ToString())]);

        Assert.All(
            new[] { malformed, malformedUntil, equal, backwards, noRange, untilTheFuture },
            refused =>
            {
                Assert.Equal(JobEventReplayError.InvalidRanges, refused.ErrorCode);
                Assert.Empty(refused.Events);
            });
    }

    [Fact]
    public void Replay_ATypeWithNoEventYet_AnswersNothingForAnOpenRangeOfItsOwnBoot()
    {
        var queue = CreateQueue();

        var replayed = queue.Replay(
            UnmatchedScan,
            [new JobEventReplayRange(new JobEventId(queue.BootTimestamp, 0).ToString(), null)]);

        // Count 0 doesn't exist, so the tab can't hold it
        Assert.Equal(JobEventReplayError.InvalidRanges, replayed.ErrorCode);
    }

    [Theory]
    [InlineData(JobEventReplayError.InvalidRanges, 400)]
    [InlineData(JobEventReplayError.EventsUnavailable, 410)]
    [InlineData(JobEventReplayError.BootMismatch, 410)]
    [InlineData(JobEventReplayError.ReplayLimitExceeded, 422)]
    public void StatusOf_EachRefusalHasItsOwnStatus(string code, int status)
    {
        Assert.Equal(status, JobEventReplayError.StatusOf(code));
    }

    private static JobEventQueue CreateQueue(JobEventLimits? limits = null) =>
        new(NullLogger<JobEventQueue>.Instance, limits ?? new JobEventLimits { PendingPerType = RoomForEverything });

    private static List<JobEvent> Fill(JobEventQueue queue, int count) =>
        Enumerable.Range(0, count)
            .Select(_ => queue.Enqueue(
                UnmatchedScan,
                "UnmatchedScanJobChanged",
                Guid.NewGuid(),
                null,
                new Dictionary<string, object?>()))
            .ToList();

    private static JobEventReplayRange Range(JobEvent after, JobEvent? until) =>
        new(after.EventId.ToString(), until?.EventId.ToString());

    // The refusals come from the ids alone: a range of millions of events (the ids of a long-running server, or a
    // forged one) must cost nothing, not be built and then counted
    [Fact]
    public void Replay_AHugeRange_IsRefusedByTheLimit_WithoutGatheringTheEventsItAsksFor()
    {
        var buffer = BufferStartingAt(FarCount);
        var range = new JobEventReplayRange(IdOf(1).ToString(), null);

        var (result, allocated) = Measure(() => buffer.Replay([range]));

        Assert.Equal(JobEventReplayError.ReplayLimitExceeded, result.ErrorCode);
        Assert.True(allocated < MostAllocatedByARefusal, $"The refusal allocated {allocated} bytes");
    }

    [Fact]
    public void Replay_ARangeStartingBeforeTheOldestBufferedEvent_IsRefusedAsUnavailable_WithoutGathering()
    {
        // Inside the limit, but all of it older than what the buffer holds
        var buffer = BufferStartingAt(FarCount, ALimitAboveTheRange);
        var range = new JobEventReplayRange(IdOf(1).ToString(), IdOf(AnOldRangeEnd).ToString());

        var (result, allocated) = Measure(() => buffer.Replay([range]));

        Assert.Equal(JobEventReplayError.EventsUnavailable, result.ErrorCode);
        Assert.True(allocated < MostAllocatedByARefusal, $"The refusal allocated {allocated} bytes");
    }

    [Fact]
    public void Replay_SeveralRangesTogetherPastTheLimit_AreRefusedByTheLimit()
    {
        var buffer = BufferStartingAt(FarCount);
        var first = new JobEventReplayRange(IdOf(FarCount).ToString(), IdOf(FarCount + HalfTheLimitAndMore).ToString());
        var second = new JobEventReplayRange(IdOf(FarCount + HalfTheLimitAndMore).ToString(), IdOf(FarCount + (2 * HalfTheLimitAndMore)).ToString());

        Assert.Equal(JobEventReplayError.ReplayLimitExceeded, buffer.Replay([first, second]).ErrorCode);
    }

    private const long FarCount = 5_000_000;
    private const int ReplayLimit = 300;
    private const int HalfTheLimitAndMore = 200;
    private const int ALimitAboveTheRange = 2_000_000;
    private const long AnOldRangeEnd = 900_000;
    private const int RoomForTheRange = 1000;
    private const long MostAllocatedByARefusal = 64 * 1024;
    private const long ABootTimestamp = 1_765_000_000;

    private static JobEventId IdOf(long count) => new(ABootTimestamp, count);

    // A buffer whose events carry the counts of a server that has queued millions of them: the seam is the first
    // event's own count, so no millions are made
    private static JobEventReplayBuffer BufferStartingAt(long firstCount, int replayLimit = ReplayLimit)
    {
        var buffer = new JobEventReplayBuffer(
            ABootTimestamp,
            new JobEventLimits { ReplayBufferSize = RoomForTheRange, EventReplayLimit = replayLimit });
        for (var count = firstCount; count < firstCount + (3 * ReplayLimit); count++)
            buffer.Add(new JobEvent(UnmatchedScan, "UnmatchedScanJobChanged", IdOf(count), Guid.NewGuid(), null, new Dictionary<string, object?>()));
        return buffer;
    }

    // What the call allocated on this thread: a count, not a time, so it holds on any machine
    private static (JobEventReplayResult Result, long Allocated) Measure(Func<JobEventReplayResult> replay)
    {
        var before = GC.GetAllocatedBytesForCurrentThread();
        var result = replay();
        return (result, GC.GetAllocatedBytesForCurrentThread() - before);
    }
}
