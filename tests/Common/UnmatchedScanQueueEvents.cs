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
using System.Runtime.CompilerServices;
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Infrastructure.Realtime.JobEvents;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Common;

/// <summary>
/// An unmatched scan queue whose job events the test can read back: the stops it announced and the changes
/// it made, as the page is told of them. The queue itself only enqueues them in a real job event queue, which
/// nothing sends here.
/// </summary>
internal static class UnmatchedScanQueueEvents
{
    private sealed class Observed(JobEventQueue events)
    {
        public JobEventQueue Events { get; } = events;
        public Queue<JobEvent> Stopped { get; } = new();
        public Queue<JobEvent> Changes { get; } = new();
    }

    private static readonly ConditionalWeakTable<UnmatchedScanQueueService, Observed> ObservedQueues = new();

    public static UnmatchedScanQueueService CreateObserved(
        ILogger<UnmatchedScanQueueService> logger,
        IFileSystemSemanticsResolver semanticsResolver,
        TimeProvider? clock = null)
    {
        var events = new JobEventQueue(NullLogger<JobEventQueue>.Instance, new JobEventLimits { PendingPerType = int.MaxValue });
        var queue = new UnmatchedScanQueueService(logger, semanticsResolver, clock, events);
        ObservedQueues.Add(queue, new Observed(events));
        return queue;
    }

    // Every event the queue made and nothing has taken yet, in id order
    public static IReadOnlyList<JobEvent> TakeEvents(this UnmatchedScanQueueService queue)
    {
        return ObservedOf(queue).Events.TakePending();
    }

    // A job the queue stopped from outside (a cancel, or the page's fail), once, as it was stopped
    public static bool TryReadStopped(this UnmatchedScanQueueService queue, out UnmatchedScanJob? stoppedJob)
    {
        var observed = Sort(queue);
        stoppedJob = null;
        if (!observed.Stopped.TryDequeue(out var stopEvent)) return false;
        queue.TryFindJob(stopEvent.JobExternalId!.Value, out stoppedJob);
        return true;
    }

    // A change of a job the page can't see coming (made, taken, replaced, expired)
    public static bool TryReadChange(this UnmatchedScanQueueService queue, out UnmatchedScanJobChange? change)
    {
        var observed = Sort(queue);
        change = null;
        if (!observed.Changes.TryDequeue(out var changeEvent)) return false;
        change = ToChange(changeEvent);
        return true;
    }

    // Takes what is pending into the two lists the readers above go through
    private static Observed ObservedOf(UnmatchedScanQueueService queue) =>
        ObservedQueues.TryGetValue(queue, out var found)
            ? found
            : throw new InvalidOperationException("The queue was not made by CreateObserved.");

    private static Observed Sort(UnmatchedScanQueueService queue)
    {
        var observed = ObservedOf(queue);
        foreach (var jobEvent in observed.Events.TakePending())
        {
            if (jobEvent.EventName == UnmatchedScanEventNames.JobChanged) observed.Changes.Enqueue(jobEvent);
            else if (IsStop(jobEvent)) observed.Stopped.Enqueue(jobEvent);
        }

        return observed;
    }

    private static bool IsStop(JobEvent completeEvent) =>
        completeEvent.Payload.ContainsKey("canceled")
        || (completeEvent.Payload.GetValueOrDefault("status") as string == UnmatchedScanStatus.Failed
            && UnmatchedScanFailureReason.IsReportedByPage(completeEvent.Payload.GetValueOrDefault("errorReason") as string));

    private static UnmatchedScanJobChange ToChange(JobEvent changeEvent)
    {
        var payload = changeEvent.Payload;
        UnmatchedScanBlocker? blockedBy = null;
        if (payload.TryGetValue("blockedBy", out var blocker) && blocker != null)
        {
            var blockerType = blocker.GetType();
            blockedBy = new UnmatchedScanBlocker(
                (string)blockerType.GetProperty("rootFolderPath")!.GetValue(blocker)!,
                (DateTime)blockerType.GetProperty("startedAt")!.GetValue(blocker)!,
                (string)blockerType.GetProperty("status")!.GetValue(blocker)!);
        }

        return new UnmatchedScanJobChange(
            changeEvent.JobExternalId!.Value,
            (string)payload["status"]!,
            payload.TryGetValue("replacedBy", out var replacedBy) ? (Guid?)replacedBy : null,
            payload.TryGetValue("rootFolderPath", out var rootFolderPath) ? (string?)rootFolderPath : null,
            payload.TryGetValue("startedAt", out var startedAt) ? (DateTime?)startedAt : null,
            blockedBy);
    }
}
