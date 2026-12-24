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
using System.Text.Json;
using Listenarr.Application.Realtime.JobEvents;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // A canceled scan is ended for the page at once, but the one worker may still be listing its folder. The next scan
    // waits for it, and says so: queued behind that scan, settled like any queued start once the worker takes it
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueCanceledWorkerTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueCanceledWorkerTests : BaseTests
    {
        private const string FirstFolder = "/library/first";
        private const string OtherFolder = "/library/other";
        private const string ThirdFolder = "/library/third";
        private static readonly JobEventOrigin FirstTab = new("browser-1", "session-1");
        private static readonly JobEventOrigin OtherTab = new("browser-2", "session-2");

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task EnqueueAsync_WhileTheWorkerStillRunsACanceledScan_IsQueuedBehindIt(bool sameFolder)
        {
            var queue = CreateQueue();
            var canceled = await CancelAScanTheWorkerStillRunsAsync(queue);

            var next = await queue.EnqueueAsync(sameFolder ? FirstFolder : OtherFolder, Guid.NewGuid(), OtherTab);

            Assert.Equal(UnmatchedScanStartOutcome.Queued, next.Outcome);
            Assert.Equal(FirstFolder, next.BlockedBy!.RootFolderPath);
            // The page can tell a scan that already ended from one that runs
            Assert.Equal(UnmatchedScanStatus.Canceled, next.BlockedBy.Status);
            Assert.NotEqual(canceled, next.JobExternalId);
        }

        [Fact]
        public async Task EnqueueAsync_AfterTheWorkerLeftTheCanceledScan_IsNotBlockedByIt()
        {
            var queue = CreateQueue();
            var canceledJobId = Guid.Empty;
            await CancelAScanTheWorkerStillRunsAsync(queue);
            Assert.True(queue.TryGetJob(JobIdOf(queue), out var job));
            canceledJobId = job!.Id;

            queue.ReleaseWorker(canceledJobId);
            var next = await queue.EnqueueAsync(OtherFolder, Guid.NewGuid(), OtherTab);

            Assert.Equal(UnmatchedScanStartOutcome.Started, next.Outcome);
            Assert.Null(next.BlockedBy);
        }

        // The worker leaves one job at a time: the release of another job (a stale or repeated one) changes nothing
        [Fact]
        public async Task ReleaseWorker_OfAnotherJob_LeavesTheWorkersJobInPlace_SoItStillBlocksTheNextStart()
        {
            var queue = CreateQueue();
            await CancelAScanTheWorkerStillRunsAsync(queue);

            queue.ReleaseWorker(Guid.NewGuid());
            var next = await queue.EnqueueAsync(OtherFolder, Guid.NewGuid(), OtherTab);

            Assert.Equal(UnmatchedScanStartOutcome.Queued, next.Outcome);
            Assert.Equal(FirstFolder, next.BlockedBy!.RootFolderPath);
        }

        // An active scan ahead is what a new start waits behind (and what its page asks about): the ended scan the worker
        // is still inside only blocks when nothing active is ahead of it
        [Fact]
        public async Task EnqueueAsync_AnActiveScanIsAheadOfTheCanceledOneTheWorkerRuns_IsBlockedByTheActiveOne()
        {
            var queue = CreateQueue();
            await CancelAScanTheWorkerStillRunsAsync(queue);
            var second = Guid.NewGuid();
            var behindCanceled = await queue.EnqueueAsync(FirstFolder, second, OtherTab);
            Assert.Equal(UnmatchedScanStatus.Canceled, behindCanceled.BlockedBy!.Status);
            queue.TakeEvents();
            var third = Guid.NewGuid();

            var answer = await queue.EnqueueAsync(ThirdFolder, third, FirstTab);

            Assert.Equal(UnmatchedScanStartOutcome.Queued, answer.Outcome);
            Assert.Equal(UnmatchedScanStatus.Queued, answer.BlockedBy!.Status);
            Assert.Equal(FirstFolder, answer.BlockedBy.RootFolderPath);
            // The second scan (another browser's) is the one named, not the canceled one: told apart by when it started
            Assert.True(queue.TryFindJob(second, out var secondJob));
            Assert.Equal(secondJob!.EnqueuedAt, answer.BlockedBy.StartedAt);
            var listed = queue.ListJobs();
            Assert.Equal(UnmatchedScanStatus.Queued, listed.Single(listing => listing.JobExternalId == third).BlockedBy!.Status);
            Assert.Equal(UnmatchedScanStatus.Canceled, listed.Single(listing => listing.JobExternalId == second).BlockedBy!.Status);
            var queued = Assert.Single(queue.TakeEvents(), jobEvent => jobEvent.JobExternalId == third);
            var blockedBy = JsonSerializer.SerializeToElement(queued.Payload["blockedBy"]);
            Assert.Equal(UnmatchedScanStatus.Queued, blockedBy.GetProperty("status").GetString());
        }

        // The page-failed scan the worker still runs is a blocker that ended too, and says Failed
        [Fact]
        public async Task EnqueueAsync_WhileTheWorkerStillRunsAScanThePageFailed_IsQueuedBehindIt_AsFailed()
        {
            var queue = CreateQueue();
            _firstScan = Guid.NewGuid();
            await queue.EnqueueAsync(FirstFolder, _firstScan, FirstTab);
            Assert.True(queue.TryFindJob(_firstScan, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Processing);
            queue.Fail(_firstScan, "start-unanswered", FirstTab);

            var next = await queue.EnqueueAsync(OtherFolder, Guid.NewGuid(), OtherTab);

            Assert.Equal(UnmatchedScanStatus.Failed, next.BlockedBy!.Status);
        }

        // Everywhere the blocker is told, with the status it has when read: the listing, and the Queued event
        [Fact]
        public async Task TheBlockersStatus_IsToldInTheListingAndTheQueuedEvent()
        {
            var queue = CreateQueue();
            await CancelAScanTheWorkerStillRunsAsync(queue);
            queue.TakeEvents();
            var next = Guid.NewGuid();

            await queue.EnqueueAsync(OtherFolder, next, OtherTab);

            var listed = queue.ListJobs().Single(listing => listing.JobExternalId == next);
            Assert.Equal(UnmatchedScanStatus.Canceled, listed.BlockedBy!.Status);
            var queued = Assert.Single(queue.TakeEvents(), jobEvent => jobEvent.JobExternalId == next);
            var blockedBy = JsonSerializer.SerializeToElement(queued.Payload["blockedBy"]);
            Assert.Equal(UnmatchedScanStatus.Canceled, blockedBy.GetProperty("status").GetString());
            Assert.Equal(FirstFolder, blockedBy.GetProperty("rootFolderPath").GetString());
        }

        // Settled like any start that waited: the worker taking it tells the page it was settled automatically
        [Fact]
        public async Task TheQueuedStart_WhenTheWorkerTakesIt_IsToldSettledAutomatically()
        {
            var queue = CreateQueue();
            await CancelAScanTheWorkerStillRunsAsync(queue);
            var next = Guid.NewGuid();
            await queue.EnqueueAsync(OtherFolder, next, OtherTab);
            Assert.True(queue.TryFindJob(next, out var nextJob));
            queue.ReleaseWorker(JobIdOf(queue));
            queue.TakeEvents();

            queue.UpdateJob(nextJob!.Id, UnmatchedScanStatus.Processing);

            var taken = Assert.Single(queue.TakeEvents());
            Assert.Equal(true, taken.Payload["settledAutomatically"]);
        }

        private Guid _firstScan;

        private Guid JobIdOf(UnmatchedScanQueueService queue)
        {
            Assert.True(queue.TryFindJob(_firstScan, out var job));
            return job!.Id;
        }

        // The scan was taken by the worker (Processing), then canceled while the worker was still inside it
        private async Task<Guid> CancelAScanTheWorkerStillRunsAsync(UnmatchedScanQueueService queue)
        {
            _firstScan = Guid.NewGuid();
            await queue.EnqueueAsync(FirstFolder, _firstScan, FirstTab);
            Assert.True(queue.TryFindJob(_firstScan, out var job));
            queue.UpdateJob(job!.Id, UnmatchedScanStatus.Processing);
            Assert.Equal(UnmatchedScanStatus.Canceled, queue.Cancel(_firstScan, FirstTab));
            return _firstScan;
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
