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
    // A browser that did not start a scan learns of it as it starts: a job made (Queued) and the worker
    // taking it (Processing) are handed over once each, as the queue changes them. A join or a resend
    // makes no job, so it tells nothing
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueStartChangeTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueStartChangeTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";

        [Fact]
        public async Task EnqueueAsync_ANewJob_HandsOverOneQueuedChangeWithItsFolderAndStartTime()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = Guid.NewGuid();

            await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            var change = Assert.Single(Drain(queue));
            Assert.Equal(
                new UnmatchedScanJobChange(
                    jobExternalId,
                    UnmatchedScanStatus.Queued,
                    RootFolderPath: RootFolderPath,
                    StartedAt: clock.GetUtcNow().UtcDateTime),
                change);
        }

        // Another job is active: the change says what the new one waits behind, as the start's answer does
        [Fact]
        public async Task EnqueueAsync_ANewJobBehindAnotherFolder_NamesWhatItWaitsBehind()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());
            var firstStartedAt = clock.GetUtcNow().UtcDateTime;
            clock.Advance(TimeSpan.FromSeconds(3));
            var second = Guid.NewGuid();
            Drain(queue);

            await queue.EnqueueAsync(RootFolderPath, second);

            var change = Assert.Single(Drain(queue));
            Assert.Equal(second, change.JobExternalId);
            Assert.Equal(new UnmatchedScanBlocker(OtherFolderPath, firstStartedAt, UnmatchedScanStatus.Queued), change.BlockedBy);
            Assert.Equal(clock.GetUtcNow().UtcDateTime, change.StartedAt);
        }

        [Fact]
        public async Task EnqueueAsync_AJoinAndAResend_MakeNoJob_SoHandOverNothing()
        {
            var queue = CreateQueue(new MovableClock());
            var first = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, first);
            Drain(queue);

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            await queue.EnqueueAsync(RootFolderPath, first);

            Assert.Empty(Drain(queue));
        }

        [Fact]
        public async Task UpdateJob_TheWorkerTakingAJob_HandsOverOneProcessingChangeWithItsFolderAndStartTime()
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            var enqueuedAt = clock.GetUtcNow().UtcDateTime;
            clock.Advance(TimeSpan.FromSeconds(2));
            Drain(queue);

            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);

            var change = Assert.Single(Drain(queue));
            Assert.Equal(
                new UnmatchedScanJobChange(
                    jobExternalId,
                    UnmatchedScanStatus.Processing,
                    RootFolderPath: RootFolderPath,
                    StartedAt: enqueuedAt),
                change);
        }

        // Its end has its own event; a canceled job the worker still reaches never starts
        [Fact]
        public async Task UpdateJob_ACompletionOrACanceledJob_HandsOverNoStartChange()
        {
            var queue = CreateQueue(new MovableClock());
            var completedId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());
            queue.UpdateJob(completedId, UnmatchedScanStatus.Processing);
            var canceled = Guid.NewGuid();
            var canceledId = await queue.EnqueueJobIdAsync(OtherFolderPath, canceled);
            queue.Cancel(canceled);
            Drain(queue);

            queue.UpdateJob(completedId, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            queue.UpdateJob(canceledId, UnmatchedScanStatus.Processing);

            Assert.Empty(Drain(queue));
        }

        // One channel keeps the order a page needs: it knows the job before it sees it start
        [Fact]
        public async Task EnqueueAsync_ThenTheWorker_HandOverQueuedBeforeProcessing()
        {
            var queue = CreateQueue(new MovableClock());
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, Guid.NewGuid());
            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);

            Assert.Equal(
                [UnmatchedScanStatus.Queued, UnmatchedScanStatus.Processing],
                Drain(queue).Select(change => change.Status));
        }

        private static List<UnmatchedScanJobChange> Drain(UnmatchedScanQueueService queue)
        {
            var changes = new List<UnmatchedScanJobChange>();
            while (queue.TryReadChange(out var change)) changes.Add(change);
            return changes;
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
    }
}
