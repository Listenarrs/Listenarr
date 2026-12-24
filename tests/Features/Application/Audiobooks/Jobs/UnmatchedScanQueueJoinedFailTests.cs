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
    // A joining tab that gives up on its own start (a fail under its joined id) ends only that id: the scan it joined
    // is shared, and keeps running for the origin and the other joiners. A cancel is the Jobs page's own, and still
    // stops the scan
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueJoinedFailTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueJoinedFailTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string PageReason = "start-unanswered";
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");
        private static readonly JobEventOrigin Joiner = new("browser-2", "session-3");
        private static readonly JobEventOrigin Stranger = new("browser-3", "session-4");

        [Theory]
        [InlineData("joiner")]
        [InlineData("origin")]
        public async Task Fail_UnderAJoinedId_EndsOnlyThatId_TheScanKeepsRunning_NoEvent(string sender)
        {
            var queue = CreateQueue();
            var (scan, joinedId) = await StartAndJoinAsync(queue);
            queue.TakeEvents();

            var status = queue.Fail(joinedId, PageReason, sender == "joiner" ? Joiner : FirstTab);

            Assert.Equal(UnmatchedScanStatus.Failed, status);
            Assert.True(queue.TryFindJob(scan, out var job));
            Assert.Equal(UnmatchedScanStatus.Queued, job!.Snapshot().Status);
            Assert.False(job.CancellationToken.IsCancellationRequested);
            Assert.Empty(queue.TakeEvents());
            Assert.False(queue.TryFindJob(joinedId, out _));
            Assert.True(queue.TryFindRecord(joinedId, out var record));
            Assert.Equal(UnmatchedScanStatus.Failed, record!.Status);
            Assert.Equal(PageReason, record.ErrorReason);
            Assert.Equal(scan, record.ScanJobExternalId);
        }

        [Fact]
        public async Task Fail_UnderAJoinedId_FromAStranger_IsRefused_AndChangesNothing()
        {
            var queue = CreateQueue();
            var (_, joinedId) = await StartAndJoinAsync(queue);

            Assert.Throws<UnmatchedScanNotParticipantException>(() => queue.Fail(joinedId, PageReason, Stranger));

            Assert.True(queue.TryFindJob(joinedId, out _));
            Assert.False(queue.TryFindRecord(joinedId, out _));
        }

        [Fact]
        public async Task Fail_UnderAJoinedIdAgain_AnswersFailedWithTheSameRecord()
        {
            var queue = CreateQueue();
            var (_, joinedId) = await StartAndJoinAsync(queue);
            queue.Fail(joinedId, PageReason, Joiner);

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Fail(joinedId, PageReason, Joiner));
        }

        [Fact]
        public async Task Start_OfAJoinedIdThatFailed_IsToldItFailed_NamingTheScan_OnBothSends()
        {
            var queue = CreateQueue();
            var (scan, joinedId) = await StartAndJoinAsync(queue);
            queue.Fail(joinedId, PageReason, Joiner);

            foreach (var resend in new[] { false, true })
            {
                var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                    () => queue.EnqueueAsync(RootFolderPath, joinedId, Joiner, resend));
                Assert.Equal(UnmatchedScanStatus.Failed, ended.Record.Status);
                Assert.Equal(scan, ended.Record.ScanJobExternalId);
            }
        }

        [Fact]
        public async Task Cancel_UnderAJoinedId_StillCancelsTheScan()
        {
            var queue = CreateQueue();
            var (scan, joinedId) = await StartAndJoinAsync(queue);
            queue.TakeEvents();

            var status = queue.Cancel(joinedId, Joiner);

            Assert.Equal(UnmatchedScanStatus.Canceled, status);
            Assert.True(queue.TryFindJob(scan, out var job));
            Assert.Equal(UnmatchedScanStatus.Canceled, job!.Snapshot().Status);
            Assert.Single(queue.TakeEvents());
        }

        [Fact]
        public async Task EnqueueAsync_AJoinPastTheCapOfJoiners_IsAnsweredJoined_ButTheJoinerIsNotAdded()
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            for (var joiner = 0; joiner < UnmatchedScanJob.MaxJoinedIds; joiner++)
                await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), OriginOf(joiner));
            queue.TakeEvents();

            var past = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), OriginOf(UnmatchedScanJob.MaxJoinedIds));

            Assert.Equal(UnmatchedScanStartOutcome.Joined, past.Outcome);
            Assert.Equal(scan, past.JobExternalId);
            Assert.True(queue.TryFindJob(scan, out var job));
            var joinedBy = job!.Snapshot().Actors.JoinedBy;
            Assert.Equal(UnmatchedScanJob.MaxJoinedIds, joinedBy.Count);
            Assert.DoesNotContain(OriginOf(UnmatchedScanJob.MaxJoinedIds), joinedBy);
            Assert.Empty(queue.TakeEvents());
        }

        // A failed joined id keeps its slot (it counts in the cap), so a tab that joins and gives up in a loop can't make
        // room for more ids than the scan holds
        [Fact]
        public async Task Fail_AJoinedId_KeepsItsSlot_SoAJoinAndFailLoopCannotFreeSlots()
        {
            var queue = CreateQueue();
            var scan = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            for (var joiner = 0; joiner < UnmatchedScanJob.MaxJoinedIds; joiner++)
            {
                var joinedId = Guid.NewGuid();
                await queue.EnqueueAsync(RootFolderPath, joinedId, Joiner);
                queue.Fail(joinedId, PageReason, Joiner);
            }

            var past = Guid.NewGuid();
            var joined = await queue.EnqueueAsync(RootFolderPath, past, Joiner);

            Assert.Equal(UnmatchedScanStartOutcome.Joined, joined.Outcome);
            Assert.Equal(scan, joined.JobExternalId);
            Assert.False(queue.TryFindJob(past, out _));
        }

        // The record of a failed joined id can be forgotten (a day) while the scan is still held: the id then starts as an
        // unknown one and joins, but it must not be attached to the scan again
        [Fact]
        public async Task EnqueueAsync_OfAFailedJoinedIdWhoseRecordWasForgotten_JoinsWithoutBeingAttachedAgain()
        {
            var clock = new MovableClock();
            var queue = UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
            var scan = Guid.NewGuid();
            var failedId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            await queue.EnqueueAsync(RootFolderPath, failedId, Joiner);
            queue.Fail(failedId, PageReason, Joiner);
            clock.Advance(UnmatchedScanJobRecords.RetainedFor + TimeSpan.FromMinutes(1));
            Assert.False(queue.TryFindRecord(failedId, out _));

            var again = await queue.EnqueueAsync(RootFolderPath, failedId, Joiner, resend: true);

            Assert.Equal(UnmatchedScanStartOutcome.Joined, again.Outcome);
            Assert.Equal(scan, again.JobExternalId);
            Assert.False(queue.TryFindJob(failedId, out _));
        }

        // After the drop the failed id follows the scan like the other joined ids: its record carries the scan's actors and
        // its latest event, and keeps Failed with its own reason
        [Fact]
        public async Task Forget_AScanWithAFailedJoinedId_GivesThatIdTheScansActorsAndLatestEvent_KeepingItsFailure()
        {
            var clock = new MovableClock();
            var queue = UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
            var scan = Guid.NewGuid();
            var failedId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            await queue.EnqueueAsync(RootFolderPath, failedId, Joiner);
            queue.Fail(failedId, PageReason, Joiner);
            // Joined after the failure: the scan's actors at its end hold it, so the failed id's record must too
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid(), Stranger);
            Assert.True(queue.TryFindJob(scan, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));
            Assert.True(queue.TryFindRecord(scan, out _));
            var dropEvent = queue.TakeEvents().Last(jobEvent => jobEvent.JobExternalId == scan);

            queue.OnSent(dropEvent);

            Assert.True(queue.TryFindRecord(failedId, out var record));
            Assert.Equal(UnmatchedScanStatus.Failed, record!.Status);
            Assert.Equal(PageReason, record.ErrorReason);
            Assert.Equal(scan, record.ScanJobExternalId);
            Assert.Equal(dropEvent.EventId, record.LatestEventId);
            Assert.Equal(FirstTab, record.Actors!.Origin);
            Assert.Contains(Joiner, record.Actors.JoinedBy);
            Assert.Contains(Stranger, record.Actors.JoinedBy);
        }

        private static JobEventOrigin OriginOf(int index) => new($"joiner-browser-{index}", "joiner-session");

        private static async Task<(Guid Scan, Guid JoinedId)> StartAndJoinAsync(UnmatchedScanQueueService queue)
        {
            var scan = Guid.NewGuid();
            var joinedId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, scan, FirstTab);
            var joined = await queue.EnqueueAsync(RootFolderPath, joinedId, Joiner);
            Assert.Equal(UnmatchedScanStartOutcome.Joined, joined.Outcome);
            return (scan, joinedId);
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
