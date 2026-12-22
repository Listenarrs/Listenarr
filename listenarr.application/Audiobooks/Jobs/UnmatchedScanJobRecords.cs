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

namespace Listenarr.Application.Audiobooks.Jobs
{
    // What the server remembers of a job external id it no longer holds as a job, or never held
    public sealed record UnmatchedScanJobRecord(
        string Status,
        Guid? ReplacedBy,
        string? ErrorReason,
        DateTime RecordedAt,
        // What the job it stands for told about who acted and its latest sent event; none for an id
        // recorded before its start
        UnmatchedScanActors? Actors = null,
        JobEventId? LatestEventId = null,
        // How the job ended, for a record made by a Replaced or Expired drop
        UnmatchedScanEnd? End = null,
        // For the record of an id that joined a scan: the scan's own jobExternalId, whose end this is
        Guid? ScanJobExternalId = null,
        // For the record of a scan that had joined ids: they follow its latest sent event (the drop's own event is sent
        // after the records are made)
        IReadOnlyList<Guid>? JoinedIds = null);

    // What a status or results query reads, found in one step: the held job the id leads to, else the record of it (and,
    // for the record of a joined id whose scan is still held, that scan's latest sent event, which the record follows)
    public sealed record UnmatchedScanFound(
        UnmatchedScanJob? Job,
        UnmatchedScanJobRecord? Record,
        JobEventId? ScanLatestEventId);

    // The records of the ids the server holds no job for, oldest first. Not thread-safe: the queue
    // guards it with its _enqueueGate (a cancel or a start checks and records in one step with the job)
    internal sealed class UnmatchedScanJobRecords
    {
        // Longer than a job: a page that was away for a day still learns what became of its job
        internal static readonly TimeSpan RetainedFor = TimeSpan.FromHours(24);
        // More than a page can make in a day, so the cap only stops a client from growing the server's
        // memory by sending cancels or fails
        internal const int MaxRecords = 5000;
        // The records of ids no start ever reached (a cancel or a fail sent first): a store of their own, so a
        // flood of them evicts only each other and never what became of a job the server held
        internal const int MaxPreStartRecords = 500;
        // The records of the ids that joined a scan (up to MaxJoinedIds of them per scan, so more than a day of scans
        // makes): a store of their own, so joins evict only each other and never what became of a job
        internal const int MaxJoinedRecords = 5000;

        private readonly RecordStore _held = new(MaxRecords);
        private readonly RecordStore _preStart = new(MaxPreStartRecords);
        private readonly RecordStore _joined = new(MaxJoinedRecords);

        public void Purge(DateTime now)
        {
            _held.Purge(now);
            _preStart.Purge(now);
            _joined.Purge(now);
        }

        // The id of the latest event sent for a job already recorded (its drop was announced, and sent after)
        public void SetLatestEventId(Guid jobExternalId, JobEventId eventId)
        {
            if (!_held.TrySetLatestEventId(jobExternalId, eventId)
                && !_preStart.TrySetLatestEventId(jobExternalId, eventId)
                && !_joined.TrySetLatestEventId(jobExternalId, eventId))
                return;
            // A joined id's own record has no joined ids, so this goes one level only
            if (TryGet(jobExternalId, out var record) && record?.JoinedIds is { } joinedIds)
                foreach (var joinedId in joinedIds) SetLatestEventId(joinedId, eventId);
        }

        public bool TryGet(Guid jobExternalId, out UnmatchedScanJobRecord? record) =>
            _held.TryGet(jobExternalId, out record)
            || _preStart.TryGet(jobExternalId, out record)
            || _joined.TryGet(jobExternalId, out record);

        // The first record of an id stands, in whichever store: what became of a job is never rewritten. The
        // empty id can never be started (a start refuses it): nothing to remember
        public void Add(Guid jobExternalId, UnmatchedScanJobRecord record, bool beforeStart = false)
        {
            if (jobExternalId == Guid.Empty || TryGet(jobExternalId, out _)) return;
            (beforeStart ? _preStart : _held).Add(jobExternalId, record);
        }

        // The record of an id that joined a scan, in its own store; the first record of an id stands, as in Add
        public void AddJoined(Guid jobExternalId, UnmatchedScanJobRecord record)
        {
            if (jobExternalId == Guid.Empty || TryGet(jobExternalId, out _)) return;
            _joined.Add(jobExternalId, record);
        }

        // A failed joined id's record, made when it failed, joins the scan's end: the scan's actors and latest event
        public void FollowScan(Guid joinedId, UnmatchedScanActors? actors, JobEventId? latestEventId) =>
            _joined.TryFollow(joinedId, actors, latestEventId);

        // One capped, ageing set of records
        private sealed class RecordStore(int cap)
        {
            // In the order the records were made, so the oldest is at the front: the purge and the cap both
            // take from there. A clock set back only delays the purge of the records behind it (the cap
            // still bounds them)
            private readonly Queue<(Guid JobExternalId, DateTime RecordedAt)> _byAge = new();
            private readonly Dictionary<Guid, UnmatchedScanJobRecord> _byJobExternalId = new();

            public void Purge(DateTime now)
            {
                while (_byAge.TryPeek(out var oldest) && oldest.RecordedAt + RetainedFor <= now)
                {
                    _byAge.Dequeue();
                    _byJobExternalId.Remove(oldest.JobExternalId);
                }
            }

            public bool TryGet(Guid jobExternalId, out UnmatchedScanJobRecord? record) =>
                _byJobExternalId.TryGetValue(jobExternalId, out record);

            public bool TrySetLatestEventId(Guid jobExternalId, JobEventId eventId)
            {
                if (!_byJobExternalId.TryGetValue(jobExternalId, out var record)) return false;
                if (record.LatestEventId is not { } known || known.CompareTo(eventId) < 0)
                    _byJobExternalId[jobExternalId] = record with { LatestEventId = eventId };
                return true;
            }

            public void TryFollow(Guid jobExternalId, UnmatchedScanActors? actors, JobEventId? latestEventId)
            {
                if (_byJobExternalId.TryGetValue(jobExternalId, out var record))
                    _byJobExternalId[jobExternalId] = record with { Actors = actors, LatestEventId = latestEventId ?? record.LatestEventId };
            }

            public void Add(Guid jobExternalId, UnmatchedScanJobRecord record)
            {
                _byJobExternalId[jobExternalId] = record;
                _byAge.Enqueue((jobExternalId, record.RecordedAt));
                if (_byJobExternalId.Count > cap) _byJobExternalId.Remove(_byAge.Dequeue().JobExternalId);
            }
        }
    }
}
