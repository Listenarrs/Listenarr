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

namespace Listenarr.Infrastructure.Realtime.JobEvents
{
    // The last events of one job type, in event id order. An event is added when it is queued, so one whose
    // send failed can still be fetched; one dropped by an overflow stays as a marked gap. Not thread-safe:
    // the queue guards it with its own lock
    internal sealed class JobEventReplayBuffer(long bootTimestamp, JobEventLimits limits)
    {
        private sealed class BufferedEvent(JobEvent jobEvent)
        {
            public JobEvent Event { get; } = jobEvent;
            public bool Lost { get; set; }
        }

        // Counts are consecutive, so the event of a count sits at count - the first held count
        private readonly List<BufferedEvent> _events = [];
        private long _firstCount;

        private long LatestCount => _firstCount + _events.Count - 1;

        public JobEventId? Latest =>
            _events.Count == 0 ? null : _events[^1].Event.EventId;

        public void Add(JobEvent jobEvent)
        {
            if (_events.Count == 0) _firstCount = jobEvent.EventId.Count;
            _events.Add(new BufferedEvent(jobEvent));
            if (_events.Count <= limits.ReplayBufferSize) return;
            _events.RemoveAt(0);
            _firstCount++;
        }

        // The event is dropped by an overflow: a tab asking for it resyncs instead of catching up
        public void MarkLost(JobEvent jobEvent)
        {
            var index = jobEvent.EventId.Count - _firstCount;
            if (index >= 0 && index < _events.Count) _events[(int)index].Lost = true;
        }

        public JobEventReplayResult Replay(IReadOnlyList<JobEventReplayRange> ranges)
        {
            if (ranges.Count == 0) return JobEventReplayResult.Refused(JobEventReplayError.InvalidRanges);
            if (ranges.Count > limits.MaxReplayRanges)
                return JobEventReplayResult.Refused(JobEventReplayError.ReplayLimitExceeded);
            if (!TryParse(ranges, out var parsed))
                return JobEventReplayResult.Refused(JobEventReplayError.InvalidRanges);
            // Counts mean nothing across two boots: a restart makes the tab resync
            if (parsed.Any(range => range.After.BootTimestamp != bootTimestamp
                    || (range.Until is { } until && until.BootTimestamp != bootTimestamp)))
                return JobEventReplayResult.Refused(JobEventReplayError.BootMismatch);
            // An id the tab can't hold: no event with that count exists yet
            if (_events.Count == 0 || parsed.Any(range => range.After.Count > LatestCount
                    || (range.Until is { } until && until.Count > LatestCount)))
                return JobEventReplayResult.Refused(JobEventReplayError.InvalidRanges);

            // Both refusals come from the ids alone, before any event is gathered: a range of millions of events costs
            // a sum, not a list
            long asked = 0;
            var oldestAsked = long.MaxValue;
            foreach (var (after, until) in parsed)
            {
                var lastCount = until is { } closing ? closing.Count - 1 : LatestCount;
                var inRange = Math.Max(0, lastCount - after.Count);
                asked += inRange;
                if (inRange > 0) oldestAsked = Math.Min(oldestAsked, after.Count + 1);
            }

            if (asked > limits.EventReplayLimit)
                return JobEventReplayResult.Refused(JobEventReplayError.ReplayLimitExceeded);
            if (oldestAsked < _firstCount)
                return JobEventReplayResult.Refused(JobEventReplayError.EventsUnavailable);
            // At most the limit: what is asked now is held
            var counts = new SortedSet<long>();
            foreach (var (after, until) in parsed)
            {
                var lastCount = until is { } closing ? closing.Count - 1 : LatestCount;
                for (var count = after.Count + 1; count <= lastCount; count++) counts.Add(count);
            }

            var buffered = counts.Select(count => _events[(int)(count - _firstCount)]).ToList();
            return buffered.Any(entry => entry.Lost)
                ? JobEventReplayResult.Refused(JobEventReplayError.EventsUnavailable)
                : new JobEventReplayResult(buffered.Select(entry => entry.Event).ToList(), null);
        }

        // Each id well formed, and Until after After
        private static bool TryParse(
            IReadOnlyList<JobEventReplayRange> ranges,
            out List<(JobEventId After, JobEventId? Until)> parsed)
        {
            parsed = [];
            foreach (var range in ranges)
            {
                // A null in the list is not a range (the payload binder lets one through for a list of objects)
                if (range == null || !JobEventId.TryParse(range.After, out var after)) return false;
                JobEventId? until = null;
                if (range.Until != null)
                {
                    if (!JobEventId.TryParse(range.Until, out var closing) || closing.CompareTo(after) <= 0) return false;
                    until = closing;
                }

                parsed.Add((after, until));
            }

            return true;
        }
    }
}
