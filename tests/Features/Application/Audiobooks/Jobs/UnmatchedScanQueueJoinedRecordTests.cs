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
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // A joined id stands for the scan it joined: once the scan is dropped, its record keeps following the scan's latest
    // sent event, which the drop's own event moves forward after the record is made
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueJoinedRecordTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueJoinedRecordTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");
        private static readonly JobEventOrigin Joiner = new("browser-2", "session-3");

        [Fact]
        public async Task OnSent_TheEventOfADroppedScan_AlsoMovesTheRecordsOfItsJoinedIds()
        {
            var clock = new MovableClock();
            var queue = UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
            var scan = Guid.NewGuid();
            var joinedId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            await queue.EnqueueAsync(RootFolderPath, joinedId, Joiner);
            Assert.True(queue.TryFindJob(scan, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));
            Assert.True(queue.TryFindRecord(scan, out var scanRecord));
            Assert.True(queue.TryFindRecord(joinedId, out var joinedRecord));
            var dropEvent = queue.TakeEvents().Last(jobEvent => jobEvent.JobExternalId == scan);

            queue.OnSent(dropEvent);

            Assert.True(queue.TryFindRecord(scan, out scanRecord));
            Assert.Equal(dropEvent.EventId, scanRecord!.LatestEventId);
            Assert.True(queue.TryFindRecord(joinedId, out joinedRecord));
            Assert.Equal(dropEvent.EventId, joinedRecord!.LatestEventId);
        }
    }
}
