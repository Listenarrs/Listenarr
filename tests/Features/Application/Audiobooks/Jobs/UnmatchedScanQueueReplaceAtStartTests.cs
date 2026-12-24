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
    // A folder keeps only its latest scan's job: a start that creates a job drops the folder's ended
    // jobs at once, under the enqueue gate, whatever the new scan later becomes
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueReplaceAtStartTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueReplaceAtStartTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";

        [Fact]
        public async Task EnqueueAsync_AFolderWithACompletedJob_ReplacesItBeforeTheNewJobRuns_AndEmptiesTheSavedResults()
        {
            var queue = CreateQueue();
            var older = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);

            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;

            Assert.False(queue.TryFindJob(older, out _));
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(UnmatchedScanStatus.Replaced, record!.Status);
            Assert.Equal(newer, record.ReplacedBy);
            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task EnqueueAsync_ANewScanThatEndsWithoutCompleting_LeavesTheOlderOneReplaced(string ending)
        {
            var queue = CreateQueue();
            var older = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;

            End(queue, newer, ending);

            Assert.False(queue.TryFindJob(older, out _));
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(UnmatchedScanStatus.Replaced, record!.Status);
            Assert.Equal(newer, record.ReplacedBy);
            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task EnqueueAsync_AFolderWithAFailedOrCanceledJob_ReplacesItToo(string ending)
        {
            var queue = CreateQueue();
            var older = await EndedAsync(queue, RootFolderPath, ending);

            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;

            Assert.False(queue.TryFindJob(older, out _));
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(UnmatchedScanStatus.Replaced, record!.Status);
            Assert.Equal(newer, record.ReplacedBy);
        }

        [Fact]
        public async Task EnqueueAsync_AFolderWithTwoEndedJobs_ReplacesBoth()
        {
            var queue = CreateQueue();
            var failed = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Failed);
            var completed = await EndedAsync(queue, OtherFolderPath, UnmatchedScanStatus.Completed);
            var canceled = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Canceled);

            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;

            Assert.False(queue.TryFindJob(failed, out _));
            Assert.False(queue.TryFindJob(canceled, out _));
            Assert.True(queue.TryFindRecord(canceled, out var record));
            Assert.Equal(newer, record!.ReplacedBy);
            Assert.True(queue.TryFindJob(completed, out _));
        }

        [Fact]
        public async Task EnqueueAsync_AnotherFolder_IsLeftAlone()
        {
            var queue = CreateQueue();
            var other = await EndedAsync(queue, OtherFolderPath, UnmatchedScanStatus.Completed);

            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            Assert.True(queue.TryFindJob(other, out _));
            Assert.False(queue.TryFindRecord(other, out _));
            Assert.True(queue.TryGetLastJobForPath(OtherFolderPath, out _));
        }

        [Fact]
        public async Task EnqueueAsync_AStartThatQueuesBehindAnotherFolder_ReplacesToo()
        {
            var queue = CreateQueue();
            var older = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            await queue.EnqueueAsync(OtherFolderPath, Guid.NewGuid());

            var start = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            Assert.Equal(UnmatchedScanStartOutcome.Queued, start.Outcome);
            Assert.True(queue.TryFindRecord(older, out var record));
            Assert.Equal(start.JobExternalId, record!.ReplacedBy);
        }

        [Fact]
        public async Task EnqueueAsync_AStartThatJoinsTheFoldersActiveScan_ReplacesNothing()
        {
            var queue = CreateQueue();
            var active = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            var ended = await EndedAsync(queue, OtherFolderPath, UnmatchedScanStatus.Completed);

            var joined = await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());

            Assert.Equal(UnmatchedScanStartOutcome.Joined, joined.Outcome);
            Assert.Equal(active, joined.JobExternalId);
            Assert.True(queue.TryFindJob(ended, out _));
            Assert.False(queue.TryFindRecord(ended, out _));
        }

        [Fact]
        public async Task EnqueueAsync_TheSameStartSentAgainOnceItsJobCompleted_DoesNotReplaceItsOwnJob()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, jobExternalId);
            End(queue, jobExternalId, UnmatchedScanStatus.Completed);

            // A resend asks what became of its start: told how it ended, and nothing is replaced
            await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(
                () => queue.EnqueueAsync(RootFolderPath, jobExternalId, resend: true));

            Assert.True(queue.TryFindJob(jobExternalId, out _));
            Assert.False(queue.TryFindRecord(jobExternalId, out _));
            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public async Task EnqueueAsync_AStartRefusedForAnEndedId_ReplacesNothing()
        {
            var queue = CreateQueue();
            var older = await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            var canceledId = Guid.NewGuid();
            queue.Cancel(canceledId);

            await Assert.ThrowsAsync<UnmatchedScanJobEndedException>(() => queue.EnqueueAsync(RootFolderPath, canceledId));

            Assert.True(queue.TryFindJob(older, out _));
            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public async Task UpdateJob_TheNewScanCompletes_TheFolderResultsAreItsOwn()
        {
            var queue = CreateQueue();
            await EndedAsync(queue, RootFolderPath, UnmatchedScanStatus.Completed);
            var newer = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;

            End(queue, newer, UnmatchedScanStatus.Completed);

            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out var last));
            Assert.Equal(newer, last!.Snapshot().JobExternalId);
        }

        private static async Task<Guid> EndedAsync(UnmatchedScanQueueService queue, string path, string ending)
        {
            var jobExternalId = (await queue.EnqueueAsync(path, Guid.NewGuid())).JobExternalId;
            End(queue, jobExternalId, ending);
            return jobExternalId;
        }

        private static void End(UnmatchedScanQueueService queue, Guid jobExternalId, string ending)
        {
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            if (ending == UnmatchedScanStatus.Canceled) queue.Cancel(jobExternalId);
            else
                queue.UpdateJob(
                    job!.Id,
                    ending,
                    ending == UnmatchedScanStatus.Completed ? new List<UnmatchedFileResult>() : null,
                    error: ending == UnmatchedScanStatus.Failed ? "boom" : null,
                    errorReason: ending == UnmatchedScanStatus.Failed ? UnmatchedScanFailureReason.FolderChanged : null);
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            new(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
