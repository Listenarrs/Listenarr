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

// Replay through the real queue and buffer: what an overflow leaves behind, and the ranges a tab may send that
// overlap, repeat or hold nothing
[Trait("Name", "JobEventReplayRangesTests")]
[Trait("Category", "Realtime")]
public sealed class JobEventReplayRangesTests : BaseTests
{
    private const string UnmatchedScan = JobEventTypes.UnmatchedScan;
    private const int PendingLimit = 2;

    // Three events past two pending slots: all three are dropped and marked lost, and the overflow event after them is
    // the only one the tab can still get
    [Fact]
    public void Replay_AcrossAnOverflowOfTheSendingQueue_IsUnavailable_ForTheDroppedEventsAndAnyRangeHoldingThem()
    {
        var queue = CreateQueue(PendingLimit);
        var queued = Fill(queue, PendingLimit + 1);

        var dropped = queue.Replay(UnmatchedScan, [Range(queued[0], queued[2])]);
        var acrossOverflow = queue.Replay(UnmatchedScan, [Range(queued[0], null)]);

        Assert.Equal(JobEventReplayError.EventsUnavailable, dropped.ErrorCode);
        Assert.Equal(JobEventReplayError.EventsUnavailable, acrossOverflow.ErrorCode);
    }

    [Fact]
    public void Replay_AfterAnOverflow_TheEventsQueuedAfterItAreStillReplayed()
    {
        var queue = CreateQueue(PendingLimit);
        var queued = Fill(queue, PendingLimit + 1);
        queue.TakePending();
        var overflow = queue.LatestEventId(UnmatchedScan)!.Value;
        var later = Fill(queue, 2);

        var replayed = queue.Replay(UnmatchedScan, [new JobEventReplayRange(overflow.ToString(), null)]);

        Assert.Null(replayed.ErrorCode);
        Assert.Equal(later, replayed.Events);
        Assert.NotEmpty(queued);
    }

    // Only what the overflow dropped is lost: an event the sender had already taken is replayed as before
    [Fact]
    public void Replay_AnEventSentBeforeAnOverflow_IsStillReplayed()
    {
        var queue = CreateQueue(PendingLimit);
        var sent = Fill(queue, 2);
        queue.TakePending();
        var dropped = Fill(queue, PendingLimit + 1);

        var replayed = queue.Replay(UnmatchedScan, [Range(sent[0], dropped[0])]);

        Assert.Null(replayed.ErrorCode);
        Assert.Equal([sent[1]], replayed.Events);
    }

    [Fact]
    public void Replay_OverlappingRanges_AnswerEachEventOnce_InEventIdOrder()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 8);

        var replayed = queue.Replay(
            UnmatchedScan,
            [Range(events[4], events[7]), Range(events[0], events[5])]);

        Assert.Null(replayed.ErrorCode);
        Assert.Equal(events.Skip(1).Take(6), replayed.Events);
    }

    [Fact]
    public void Replay_TheSameRangeTwice_AnswersItsEventsOnce()
    {
        var queue = CreateQueue();
        var events = Fill(queue, 5);
        var range = Range(events[0], events[4]);

        var replayed = queue.Replay(UnmatchedScan, [range, range]);

        Assert.Null(replayed.ErrorCode);
        Assert.Equal(events.Skip(1).Take(3), replayed.Events);
    }

    // A null in the list is not a range: refused as a wrong request, never a null reference
    [Fact]
    public void Replay_ANullRange_IsInvalidRanges()
    {
        var queue = CreateQueue();
        Fill(queue, 3);

        var replayed = queue.Replay(UnmatchedScan, [null!]);

        Assert.Equal(JobEventReplayError.InvalidRanges, replayed.ErrorCode);
    }

    private static JobEventQueue CreateQueue(int pendingPerType = 1000) =>
        new(NullLogger<JobEventQueue>.Instance, new JobEventLimits { PendingPerType = pendingPerType });

    private static List<JobEvent> Fill(JobEventQueue queue, int count) =>
        Enumerable.Range(0, count)
            .Select(_ => queue.Enqueue(UnmatchedScan, "UnmatchedScanJobChanged", Guid.NewGuid(), null, new Dictionary<string, object?>()))
            .ToList();

    private static JobEventReplayRange Range(JobEvent after, JobEvent? until) =>
        new(after.EventId.ToString(), until?.EventId.ToString());
}
