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
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // A start tells how it went: it runs next, it waits behind another scan (which one), or it joined
    // the scan of its folder. The page shows that and never guesses it
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueStartOutcomeTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueStartOutcomeTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";
        private const string ThirdFolderPath = "/library/third";
        private const int ConcurrentStarts = 16;
        private const int ConcurrentRounds = 200;

        [Fact]
        public async Task EnqueueAsync_WithNoActiveJob_Started()
        {
            var queue = CreateQueue(new MovableClock());

            var answer = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            Assert.Equal(UnmatchedScanStartOutcome.Started, answer.Outcome);
            Assert.Null(answer.BlockedBy);
        }

        [Fact]
        public async Task EnqueueAsync_AnotherFolderIsQueued_QueuedBehindItWithItsPathAndStart()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            var firstEnqueuedAt = clock.GetUtcNow().UtcDateTime;
            clock.Advance(TimeSpan.FromMinutes(2));

            var answer = await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());

            Assert.Equal(UnmatchedScanStartOutcome.Queued, answer.Outcome);
            Assert.Equal(new UnmatchedScanBlocker(RootFolderPath, firstEnqueuedAt, UnmatchedScanStatus.Queued), answer.BlockedBy);
        }

        // The blocker is the job that runs now; the queued ones wait for it
        [Fact]
        public async Task EnqueueAsync_OneJobProcessesAndAnotherIsQueuedAhead_BlockedByTheProcessingOne()
        {
            var queue = CreateQueue(new MovableClock());
            var processing = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());
            queue.UpdateJob(processing, UnmatchedScanStatus.Processing);

            var answer = await queue.EnqueueAsync(ThirdFolderPath, Guid.NewGuid());

            Assert.Equal(UnmatchedScanStartOutcome.Queued, answer.Outcome);
            Assert.Equal(RootFolderPath, answer.BlockedBy!.RootFolderPath);
            Assert.Equal(UnmatchedScanStatus.Processing, answer.BlockedBy.Status);
        }

        // The clock does not move between the starts: the order they came in decides, not the time
        [Fact]
        public async Task EnqueueAsync_SeveralQueuedAhead_BlockedByTheOldestOne()
        {
            var queue = CreateQueue(new MovableClock());
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());

            var answer = await queue.EnqueueAsync(ThirdFolderPath, Guid.NewGuid());

            Assert.Equal(RootFolderPath, answer.BlockedBy!.RootFolderPath);
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task EnqueueAsync_TheOtherJobEnded_Started(string ending)
        {
            var queue = CreateQueue(new MovableClock());
            var other = await queue.EnqueueJobIdAsync(OtherFolderPath, Guid.NewGuid());
            if (ending == UnmatchedScanStatus.Canceled) queue.TryCancelById(other, out _);
            else queue.UpdateJob(other, ending, ending == UnmatchedScanStatus.Completed ? new List<UnmatchedFileResult>() : null, error: ending == UnmatchedScanStatus.Failed ? "boom" : null);

            var answer = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            Assert.Equal(UnmatchedScanStartOutcome.Started, answer.Outcome);
            Assert.Null(answer.BlockedBy);
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Queued)]
        [InlineData(UnmatchedScanStatus.Processing)]
        public async Task EnqueueAsync_TheFolderIsScannedUnderAnotherId_JoinedAndBlockedByThatScan(string status)
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var first = Guid.NewGuid();
            var firstJob = await queue.EnqueueJobIdAsync(RootFolderPath, first);
            var firstEnqueuedAt = clock.GetUtcNow().UtcDateTime;
            if (status == UnmatchedScanStatus.Processing) queue.UpdateJob(firstJob, UnmatchedScanStatus.Processing);
            clock.Advance(TimeSpan.FromMinutes(1));

            var answer = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            Assert.Equal(UnmatchedScanStartOutcome.Joined, answer.Outcome);
            Assert.Equal(first, answer.JobExternalId);
            Assert.Equal(new UnmatchedScanBlocker(RootFolderPath, firstEnqueuedAt, status), answer.BlockedBy);
        }

        [Fact]
        public async Task EnqueueAsync_TheSameStartAgain_WhileItIsTheOnlyJob_StartedWithTheSameId()
        {
            var queue = CreateQueue(new MovableClock());
            var id = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, id);

            var again = await queue.EnqueueAsync(RootFolderPath, id);

            Assert.Equal(id, again.JobExternalId);
            Assert.Equal(UnmatchedScanStartOutcome.Started, again.Outcome);
            Assert.Null(again.BlockedBy);
        }

        [Fact]
        public async Task EnqueueAsync_TheSameStartAgain_WhileItProcessesAndAnotherWaits_Started()
        {
            var queue = CreateQueue(new MovableClock());
            var id = Guid.NewGuid();
            var job = await queue.EnqueueJobIdAsync(RootFolderPath, id);
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());
            queue.UpdateJob(job, UnmatchedScanStatus.Processing);

            var again = await queue.EnqueueAsync(RootFolderPath, id);

            Assert.Equal(UnmatchedScanStartOutcome.Started, again.Outcome);
            Assert.Null(again.BlockedBy);
        }

        [Fact]
        public async Task EnqueueAsync_TheSameStartAgain_WhileItWaitsBehindAnother_QueuedWithTheSameBlocker()
        {
            var queue = CreateQueue(new MovableClock());
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            var id = Guid.NewGuid();
            var first = await queue.EnqueueAsync(OtherFolderPath, id);

            var again = await queue.EnqueueAsync(OtherFolderPath, id);

            Assert.Equal(UnmatchedScanStartOutcome.Queued, again.Outcome);
            Assert.Equal(first.BlockedBy, again.BlockedBy);
            Assert.Equal(RootFolderPath, again.BlockedBy!.RootFolderPath);
        }

        // A resend of a start whose job ended is told how it ended, never answered as a start (that answer would
        // only hold until the job is dropped); the first send of the id is a reused id
        [Fact]
        public async Task EnqueueAsync_TheSameStartAgain_AfterItsJobEnded_IsReusedOnTheFirstSend_AndEndedOnAResend()
        {
            var queue = CreateQueue(new MovableClock());
            var id = Guid.NewGuid();
            var job = await queue.EnqueueJobIdAsync(RootFolderPath, id);
            queue.UpdateJob(job, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());

            await Assert.ThrowsAsync<UnmatchedScanJobIdReusedException>(() => queue.EnqueueAsync(RootFolderPath, id));
            var ended = await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(() => queue.EnqueueAsync(RootFolderPath, id, resend: true));

            Assert.Equal(UnmatchedScanStatus.Completed, ended.Record.Status);
        }

        // A stress test, not a proof: the window between the sequence number and the worker's channel is
        // microseconds, so it can't be forced without a hook. What it asserts holds in every interleaving
        // of a correct queue: the worker gets the jobs in the order the starts were answered
        [Fact]
        public async Task EnqueueAsync_StartsAtTheSameTime_ReachTheWorkerInTheOrderTheyWereAnswered()
        {
            for (var iteration = 0; iteration < ConcurrentRounds; iteration++)
            {
                var queue = CreateQueue(new MovableClock());
                using var allReady = new Barrier(ConcurrentStarts);
                var starts = Enumerable.Range(0, ConcurrentStarts).Select(index => Task.Run(async () =>
                {
                    allReady.SignalAndWait();
                    return await queue.EnqueueAsync($"/library/folder-{index}", Guid.NewGuid());
                })).ToList();
                var answers = await Task.WhenAll(starts);

                var reached = new List<UnmatchedScanJob>();
                while (queue.Reader.TryRead(out var job)) reached.Add(job);

                Assert.Equal(ConcurrentStarts, reached.Count);
                Assert.Equal(reached.OrderBy(job => job.Sequence).Select(job => job.Id), reached.Select(job => job.Id));
                var started = Assert.Single(answers, answer => answer.Outcome == UnmatchedScanStartOutcome.Started);
                Assert.Equal(reached[0].JobExternalId, started.JobExternalId);
            }
        }

        [Fact]
        public async Task FindBlocker_ForAQueuedJob_NamesTheOneAheadOfIt_AndNothingForTheOthers()
        {
            var queue = CreateQueue(new MovableClock());
            var firstId = Guid.NewGuid();
            var secondId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, firstId);
            await queue.EnqueueAsync(OtherFolderPath, secondId);
            Assert.True(queue.TryFindJob(firstId, out var first));
            Assert.True(queue.TryFindJob(secondId, out var second));

            Assert.Null(queue.FindBlocker(first!, first!.Snapshot().Status));
            Assert.Equal(RootFolderPath, queue.FindBlocker(second!, second!.Snapshot().Status)!.RootFolderPath);

            queue.UpdateJob(second!.Id, UnmatchedScanStatus.Failed, error: "boom");
            Assert.Null(queue.FindBlocker(second, second.Snapshot().Status));
        }

        // The status answered comes with the blocker: a job read as Queued by the answer's snapshot gets
        // its blocker even if the job has moved on since, and one read as anything else never gets one
        [Fact]
        public async Task FindBlocker_GoesByTheStatusItIsGiven_NotByTheJobsStatusNow()
        {
            var queue = CreateQueue(new MovableClock());
            var firstId = Guid.NewGuid();
            var secondId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, firstId);
            await queue.EnqueueAsync(OtherFolderPath, secondId);
            Assert.True(queue.TryFindJob(secondId, out var second));
            Assert.Equal(UnmatchedScanStatus.Queued, second!.Snapshot().Status);

            Assert.Null(queue.FindBlocker(second, UnmatchedScanStatus.Processing));
            // The job moves on after the snapshot was taken: the status of the snapshot still decides
            queue.UpdateJob(second.Id, UnmatchedScanStatus.Processing);
            Assert.Equal(RootFolderPath, queue.FindBlocker(second, UnmatchedScanStatus.Queued)!.RootFolderPath);
        }

        [Fact]
        public async Task FindBlocker_ForAQueuedJob_WhenTheJobAheadEnded_IsNone()
        {
            var queue = CreateQueue(new MovableClock());
            var firstId = Guid.NewGuid();
            var secondId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, firstId);
            await queue.EnqueueAsync(OtherFolderPath, secondId);
            Assert.True(queue.TryFindJob(firstId, out var first));
            Assert.True(queue.TryFindJob(secondId, out var second));

            queue.Cancel(firstId);

            Assert.Null(queue.FindBlocker(second!, second!.Snapshot().Status));
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
            new(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
    }
}
