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
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Realtime.JobEvents
{
    // The sending queue of the job events, the ids, and the replay buffers. A producer enqueues under its
    // own lock and never waits on a send; the one consumer (JobEventSendingService) takes the events in
    // id order. An event's id is assigned when it is queued, so ids follow the order of the changes; they
    // are never reused, whatever becomes of the event
    public sealed class JobEventQueue : IJobEventQueue
    {
        private sealed class TypeState(long bootTimestamp, JobEventLimits limits)
        {
            public long NextCount { get; set; }
            public int Pending { get; set; }
            public JobEventReplayBuffer Replay { get; } = new(bootTimestamp, limits);
        }

        private readonly object _gate = new();
        private readonly Dictionary<string, TypeState> _types = new(StringComparer.Ordinal);
        private readonly LinkedList<JobEvent> _pending = new();
        private readonly ILogger<JobEventQueue> _logger;
        private readonly JobEventLimits _limits;
        // Replaced at every event queued: a consumer that found the queue empty is woken by the next one
        // (run continuations asynchronously, since the signal is set under the lock)
        private TaskCompletionSource _arrived = NewArrivalSignal();

        public JobEventQueue(ILogger<JobEventQueue> logger, JobEventLimits? limits = null, TimeProvider? clock = null)
        {
            _logger = logger;
            _limits = limits ?? new JobEventLimits();
            BootTimestamp = (clock ?? TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds();
        }

        public long BootTimestamp { get; }

        public int EventReplayLimit => _limits.EventReplayLimit;

        private static TaskCompletionSource NewArrivalSignal() =>
            new(TaskCreationOptions.RunContinuationsAsynchronously);

        public JobEvent Enqueue(
            string jobType,
            string eventName,
            Guid? jobExternalId,
            JobEventOrigin? triggeredBy,
            IReadOnlyDictionary<string, object?> payload,
            JobEventOrigin? origin = null)
        {
            JobEvent jobEvent;
            List<JobEvent> dropped;
            lock (_gate)
            {
                var state = StateOf(jobType);
                jobEvent = Create(state, jobType, eventName, jobExternalId, triggeredBy, payload, origin);
                if (state.Pending < _limits.PendingPerType)
                {
                    Append(state, jobEvent);
                    return jobEvent;
                }

                // Full: the sender can't keep up (or is stuck). The type's pending events, this one
                // included, are dropped and marked lost, and one overflow event, with the next id, tells
                // the tabs to resync the type. PendingPerType is larger than ReplayBufferSize by default: the oldest
                // dropped events may already be out of the buffer, and the rest are marked lost, so a replay across
                // the overflow is refused (events_unavailable) and the tab resyncs instead
                state.Replay.Add(jobEvent);
                dropped = DropPending(jobType, state);
                dropped.Add(jobEvent);
                foreach (var droppedEvent in dropped) state.Replay.MarkLost(droppedEvent);
                Append(state, Create(
                    state,
                    jobType,
                    JobEventNames.Overflow,
                    null,
                    null,
                    new Dictionary<string, object?> { ["jobType"] = jobType }));
            }

            // Outside the lock: a slow log sink must not hold every producer of every type behind it
            _logger.LogWarning(
                "The {JobType} job event queue is full (a send is stuck or too slow): {Count} pending events were dropped, from {FirstEventId} to {LastEventId}, and an overflow event was queued; tabs resync",
                jobType,
                dropped.Count,
                dropped[0].EventId,
                dropped[^1].EventId);
            return jobEvent;
        }

        public JobEventId? LatestEventId(string jobType)
        {
            lock (_gate) return _types.TryGetValue(jobType, out var state) ? state.Replay.Latest : null;
        }

        // The next event in id order, waiting for one when there is none
        public async ValueTask<JobEvent> DequeueAsync(CancellationToken cancellationToken)
        {
            while (true)
            {
                Task arrival;
                lock (_gate)
                {
                    if (_pending.First is { } first)
                    {
                        _pending.RemoveFirst();
                        _types[first.Value.JobType].Pending--;
                        return first.Value;
                    }

                    arrival = _arrived.Task;
                }

                await arrival.WaitAsync(cancellationToken);
            }
        }

        // Whether the calling thread holds the queue's lock: for the tests only (the overflow log is written without it)
        internal bool HoldsItsLock => Monitor.IsEntered(_gate);

        // Takes every pending event at once, in id order, without waiting: for the tests only (the sender
        // waits for the next one)
        internal IReadOnlyList<JobEvent> TakePending()
        {
            lock (_gate)
            {
                var taken = _pending.ToList();
                _pending.Clear();
                foreach (var state in _types.Values) state.Pending = 0;
                return taken;
            }
        }

        // The events of the ranges, or the refusal with its code (see JobEventReplayBuffer)
        public JobEventReplayResult Replay(string jobType, IReadOnlyList<JobEventReplayRange> ranges)
        {
            lock (_gate)
            {
                return _types.TryGetValue(jobType, out var state)
                    ? state.Replay.Replay(ranges)
                    : new JobEventReplayBuffer(BootTimestamp, _limits).Replay(ranges);
            }
        }

        // Called under the lock
        private TypeState StateOf(string jobType)
        {
            if (!_types.TryGetValue(jobType, out var state))
                _types[jobType] = state = new TypeState(BootTimestamp, _limits);
            return state;
        }

        private JobEvent Create(
            TypeState state,
            string jobType,
            string eventName,
            Guid? jobExternalId,
            JobEventOrigin? triggeredBy,
            IReadOnlyDictionary<string, object?> payload,
            JobEventOrigin? origin = null) =>
            new(jobType, eventName, new JobEventId(BootTimestamp, state.NextCount++), jobExternalId, triggeredBy, payload, origin);

        private void Append(TypeState state, JobEvent jobEvent)
        {
            // In the replay buffer from the moment it is queued, so an event whose send fails is still there
            state.Replay.Add(jobEvent);
            _pending.AddLast(jobEvent);
            state.Pending++;
            Interlocked.Exchange(ref _arrived, NewArrivalSignal()).TrySetResult();
        }

        private List<JobEvent> DropPending(string jobType, TypeState state)
        {
            var dropped = new List<JobEvent>();
            for (var node = _pending.First; node != null;)
            {
                var next = node.Next;
                if (node.Value.JobType == jobType)
                {
                    dropped.Add(node.Value);
                    _pending.Remove(node);
                }

                node = next;
            }

            state.Pending = 0;
            return dropped;
        }
    }
}
