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

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // The records of ids no start ever reached (a cancel or a fail sent first) have a cap of their own, so a
    // flood of them evicts only each other, never what became of a job the server held
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanJobRecordsCapTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanJobRecordsCapTests : BaseTests
    {
        private static readonly DateTime Now = new(2026, 12, 21, 0, 0, 0, DateTimeKind.Utc);

        [Fact]
        public void PreStartRecords_PastTheirCap_EvictOnlyTheOldestPreStartRecord_NeverAHeldJobsRecord()
        {
            var records = new UnmatchedScanJobRecords();
            var held = Enumerable.Range(0, 3).Select(_ => Guid.NewGuid()).ToList();
            foreach (var id in held) records.Add(id, RecordOf(UnmatchedScanStatus.Expired));
            var preStart = Enumerable.Range(0, UnmatchedScanJobRecords.MaxPreStartRecords + 1).Select(_ => Guid.NewGuid()).ToList();
            foreach (var id in preStart) records.Add(id, RecordOf(UnmatchedScanStatus.Canceled), beforeStart: true);

            Assert.False(records.TryGet(preStart[0], out _));
            Assert.True(records.TryGet(preStart[1], out _));
            Assert.True(records.TryGet(preStart[^1], out _));
            Assert.All(held, id => Assert.True(records.TryGet(id, out _)));
        }

        [Fact]
        public void HeldJobRecords_PastTheirCap_EvictTheOldest_AndLeavePreStartRecordsAlone()
        {
            var records = new UnmatchedScanJobRecords();
            var preStart = Guid.NewGuid();
            records.Add(preStart, RecordOf(UnmatchedScanStatus.Canceled), beforeStart: true);
            var held = Enumerable.Range(0, UnmatchedScanJobRecords.MaxRecords + 1).Select(_ => Guid.NewGuid()).ToList();
            foreach (var id in held) records.Add(id, RecordOf(UnmatchedScanStatus.Expired));

            Assert.False(records.TryGet(held[0], out _));
            Assert.True(records.TryGet(held[1], out _));
            Assert.True(records.TryGet(preStart, out _));
        }

        // The ids that joined a scan are many (up to MaxJoinedIds per scan): their own store, so filling it evicts only
        // the oldest joined records, never the record of a job
        [Fact]
        public void JoinedRecords_PastTheirCap_EvictOnlyTheOldestJoinedRecord_NeverAJobsRecord()
        {
            var records = new UnmatchedScanJobRecords();
            var job = Guid.NewGuid();
            records.Add(job, RecordOf(UnmatchedScanStatus.Expired));
            var joined = Enumerable.Range(0, UnmatchedScanJobRecords.MaxJoinedRecords + 1).Select(_ => Guid.NewGuid()).ToList();
            foreach (var id in joined) records.AddJoined(id, RecordOf(UnmatchedScanStatus.Expired));

            Assert.False(records.TryGet(joined[0], out _));
            Assert.True(records.TryGet(joined[1], out _));
            Assert.True(records.TryGet(job, out _));
        }

        [Fact]
        public void PreStartRecords_AreForgottenAfterADay_LikeTheOthers()
        {
            var records = new UnmatchedScanJobRecords();
            var preStart = Guid.NewGuid();
            records.Add(preStart, RecordOf(UnmatchedScanStatus.Failed), beforeStart: true);

            records.Purge(Now + UnmatchedScanJobRecords.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.False(records.TryGet(preStart, out _));
        }

        [Fact]
        public void TheFirstRecordOfAnIdStands_WhicheverStoreHoldsIt()
        {
            var records = new UnmatchedScanJobRecords();
            var id = Guid.NewGuid();
            records.Add(id, RecordOf(UnmatchedScanStatus.Canceled), beforeStart: true);

            records.Add(id, RecordOf(UnmatchedScanStatus.Expired));

            Assert.True(records.TryGet(id, out var record));
            Assert.Equal(UnmatchedScanStatus.Canceled, record!.Status);
        }

        private static UnmatchedScanJobRecord RecordOf(string status) => new(status, null, null, Now);
    }
}
