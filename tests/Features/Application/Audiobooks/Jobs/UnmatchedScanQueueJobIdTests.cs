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
    // The browser picks the scan's job id and saves it before the request, so a reload finds the
    // scan again; sending the same start twice must never run it twice
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueJobIdTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueJobIdTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";

        [Fact]
        public async Task EnqueueAsync_RequestedId_TheJobRunsUnderIt()
        {
            var queue = CreateQueue();
            var requested = Guid.NewGuid();

            var jobId = await queue.EnqueueAsync(RootFolderPath, requested);

            Assert.Equal(requested, jobId);
            Assert.True(queue.TryGetJob(requested, out var job));
            Assert.Equal(RootFolderPath, job!.RootFolderPath);
            Assert.True(queue.Reader.TryRead(out var queued));
            Assert.Equal(requested, queued.Id);
        }

        [Theory]
        [InlineData("Queued")]
        [InlineData("Completed")]
        [InlineData("Failed")]
        public async Task EnqueueAsync_SameIdAndFolderAgain_ReturnsTheSameJobWithoutRunningItTwice(string status)
        {
            var queue = CreateQueue();
            var requested = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, requested);
            if (status != "Queued") queue.UpdateJob(requested, status, new List<UnmatchedFileResult>());

            var again = await queue.EnqueueAsync(RootFolderPath, requested);

            Assert.Equal(requested, again);
            Assert.Equal(status, queue.TryGetJob(requested, out var job) ? job!.Status : null);
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_KnownIdForAnotherFolder_IsAConflict()
        {
            var queue = CreateQueue();
            var requested = Guid.NewGuid();
            await queue.EnqueueAsync(RootFolderPath, requested);

            await Assert.ThrowsAsync<UnmatchedScanJobIdConflictException>(
                () => queue.EnqueueAsync("/library/other", requested));

            Assert.Equal(RootFolderPath, queue.TryGetJob(requested, out var job) ? job!.RootFolderPath : null);
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_UnknownIdWhileTheFolderIsScanned_ReturnsTheRunningJob()
        {
            var queue = CreateQueue();
            var running = await queue.EnqueueAsync(RootFolderPath);
            queue.UpdateJob(running, "Processing");
            var requested = Guid.NewGuid();

            var jobId = await queue.EnqueueAsync(RootFolderPath, requested);

            Assert.Equal(running, jobId);
            Assert.False(queue.TryGetJob(requested, out _));
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_NoId_CreatesOne()
        {
            var queue = CreateQueue();

            var jobId = await queue.EnqueueAsync(RootFolderPath);

            Assert.NotEqual(Guid.Empty, jobId);
            Assert.True(queue.TryGetJob(jobId, out _));
        }

        [Fact]
        public async Task EnqueueAsync_TheEmptyId_IsRefused()
        {
            var queue = CreateQueue();

            await Assert.ThrowsAsync<ArgumentException>(() => queue.EnqueueAsync(RootFolderPath, Guid.Empty));
            Assert.Equal(0, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_IdenticalStartsAtOnce_CreateOneJob()
        {
            var queue = CreateQueue();
            var requested = Guid.NewGuid();

            var ids = await Task.WhenAll(Enumerable.Range(0, 32)
                .Select(_ => Task.Run(() => queue.EnqueueAsync(RootFolderPath, requested))));

            Assert.All(ids, id => Assert.Equal(requested, id));
            Assert.Equal(1, QueuedCount(queue));
        }

        // Two tabs, or a resend, starting one folder at the same moment under different ids: the
        // check for a running scan and the creation of the job are one step, so one job runs
        [Fact]
        public async Task EnqueueAsync_StartsOfOneFolderUnderDifferentIdsAtOnce_CreateOneJob()
        {
            for (var round = 0; round < 20; round++)
            {
                const int starts = 16;
                var arrived = 0;
                var together = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                var resolver = new Mock<IFileSystemSemanticsResolver>();
                // Every start waits for the others, then all go on at once
                resolver
                    .Setup(candidate => candidate.ResolveAsync(
                        It.IsAny<string>(),
                        It.IsAny<FileSystemCaseSensitivityMode>(),
                        It.IsAny<CancellationToken>()))
                    .Returns(() =>
                    {
                        if (Interlocked.Increment(ref arrived) == starts) together.TrySetResult();
                        return new ValueTask<FileSystemSemanticsResolution>(
                            together.Task.ContinueWith<FileSystemSemanticsResolution>(
                                _ => throw new IOException("no semantics in this test"),
                                TaskScheduler.Default));
                    });
                var queue = new UnmatchedScanQueueService(
                    NullLogger<UnmatchedScanQueueService>.Instance,
                    resolver.Object);

                var ids = await Task.WhenAll(Enumerable.Range(0, starts)
                    .Select(_ => Task.Run(() => queue.EnqueueAsync(RootFolderPath, Guid.NewGuid()))));

                Assert.Single(ids.Distinct());
                Assert.Equal(1, QueuedCount(queue));
            }
        }

        private static int QueuedCount(UnmatchedScanQueueService queue)
        {
            var count = 0;
            while (queue.Reader.TryRead(out _)) count++;
            return count;
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            new(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
