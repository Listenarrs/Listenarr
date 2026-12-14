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
        JobEventId? LatestEventId = null);

    // The records of the ids the server holds no job for, oldest first. Not thread-safe: the queue
    // guards it with its _enqueueGate (a cancel or a start checks and records in one step with the job)
    internal sealed class UnmatchedScanJobRecords
    {
        // Longer than a job: a page that was away for a day still learns what became of its job
        internal static readonly TimeSpan RetainedFor = TimeSpan.FromHours(24);
        // More than a page can make in a day, so the cap only stops a client from growing the server's
        // memory by sending cancels or fails
        internal const int MaxRecords = 5000;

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

        // The id of the latest event sent for a job already recorded (its drop was announced, and sent after)
        public void SetLatestEventId(Guid jobExternalId, JobEventId eventId)
        {
            if (_byJobExternalId.TryGetValue(jobExternalId, out var record)
                && (record.LatestEventId is not { } known || known.CompareTo(eventId) < 0))
                _byJobExternalId[jobExternalId] = record with { LatestEventId = eventId };
        }

        public bool TryGet(Guid jobExternalId, out UnmatchedScanJobRecord? record) =>
            _byJobExternalId.TryGetValue(jobExternalId, out record);

        // The first record of an id stands: what became of a job is never rewritten. The empty id can
        // never be started (a start refuses it): nothing to remember
        public void Add(Guid jobExternalId, UnmatchedScanJobRecord record)
        {
            if (jobExternalId == Guid.Empty || !_byJobExternalId.TryAdd(jobExternalId, record)) return;
            if (_byJobExternalId.Count > MaxRecords)
                _byJobExternalId.Remove(_byAge.Dequeue().JobExternalId);
            _byAge.Enqueue((jobExternalId, record.RecordedAt));
        }
    }
}
