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
    // The page makes each job's UUID and knows the job only by it; the server's own id stays inside.
    // Sending the same start twice never runs it twice
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueJobUUIDExternalTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueJobUUIDExternalTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";

        [Fact]
        public async Task EnqueueAsync_AJobUUIDExternal_TheJobHasItsOwnIdAndIsFoundByEither()
        {
            var queue = CreateQueue();
            var jobUUIDExternal = Guid.NewGuid();

            var jobId = await queue.EnqueueAsync(RootFolderPath, jobUUIDExternal);

            Assert.NotEqual(jobUUIDExternal, jobId);
            Assert.True(queue.TryFindJob(jobUUIDExternal, out var byUUID));
            Assert.Equal(jobId, byUUID!.Id);
            Assert.True(queue.TryFindJob(jobId, out var byId));
            Assert.Same(byUUID, byId);
            // The results are asked by the job's id only
            Assert.False(queue.TryGetJob(jobUUIDExternal, out _));
            Assert.True(queue.Reader.TryRead(out var queued));
            Assert.Equal(jobId, queued.Id);
        }

        [Theory]
        [InlineData("Queued")]
        [InlineData("Completed")]
        [InlineData("Failed")]
        public async Task EnqueueAsync_SameUUIDAndFolderAgain_ReturnsTheSameJobWithoutRunningItTwice(string status)
        {
            var queue = CreateQueue();
            var jobUUIDExternal = Guid.NewGuid();
            var jobId = await queue.EnqueueAsync(RootFolderPath, jobUUIDExternal);
            if (status != "Queued") queue.UpdateJob(jobId, status, new List<UnmatchedFileResult>());

            var again = await queue.EnqueueAsync(RootFolderPath, jobUUIDExternal);

            Assert.Equal(jobId, again);
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_KnownUUIDForAnotherFolder_IsAConflict()
        {
            var queue = CreateQueue();
            var jobUUIDExternal = Guid.NewGuid();
            var jobId = await queue.EnqueueAsync(RootFolderPath, jobUUIDExternal);

            await Assert.ThrowsAsync<UnmatchedScanJobUUIDExternalConflictException>(
                () => queue.EnqueueAsync("/library/other", jobUUIDExternal));

            Assert.Equal(RootFolderPath, queue.TryGetJob(jobId, out var job) ? job!.RootFolderPath : null);
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_UnknownUUIDWhileTheFolderIsScanned_JoinsTheRunningJob_WhichItThenFinds()
        {
            var queue = CreateQueue();
            var running = await queue.EnqueueAsync(RootFolderPath);
            queue.UpdateJob(running, "Processing");
            var jobUUIDExternal = Guid.NewGuid();

            var jobId = await queue.EnqueueAsync(RootFolderPath, jobUUIDExternal);

            Assert.Equal(running, jobId);
            Assert.Equal(1, QueuedCount(queue));
            Assert.True(queue.TryFindJob(jobUUIDExternal, out var found));
            Assert.Equal(running, found!.Id);
            Assert.True(queue.TryCancel(jobUUIDExternal, out var canceled));
            Assert.Equal(running, canceled!.Id);
            Assert.Equal("Canceled", canceled.Status);
        }

        [Fact]
        public async Task EnqueueAsync_TheEmptyUUID_IsRefused()
        {
            var queue = CreateQueue();

            await Assert.ThrowsAsync<ArgumentException>(() => queue.EnqueueAsync(RootFolderPath, Guid.Empty));
            Assert.Equal(0, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_IdenticalStartsAtOnce_CreateOneJob()
        {
            var queue = CreateQueue();
            var jobUUIDExternal = Guid.NewGuid();

            var ids = await Task.WhenAll(Enumerable.Range(0, 32)
                .Select(_ => Task.Run(() => queue.EnqueueAsync(RootFolderPath, jobUUIDExternal))));

            Assert.Single(ids.Distinct());
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task TryFindJob_AJobRemovedOrReplaced_IsNoLongerFoundByItsUUID()
        {
            var queue = CreateQueue();
            var expiredUUID = Guid.NewGuid();
            var expired = await queue.EnqueueAsync("/library/expired", expiredUUID);
            queue.UpdateJob(expired, "Completed", new List<UnmatchedFileResult>());
            Assert.True(queue.TryGetJob(expired, out var expiredJob));
            expiredJob!.CompletedAt = DateTime.UtcNow.AddHours(-2);
            var replacedUUID = Guid.NewGuid();
            var replaced = await queue.EnqueueAsync(RootFolderPath, replacedUUID);
            queue.UpdateJob(replaced, "Completed", new List<UnmatchedFileResult>());
            var newer = await queue.EnqueueAsync(RootFolderPath);

            queue.UpdateJob(newer, "Completed", new List<UnmatchedFileResult>());

            Assert.False(queue.TryFindJob(expiredUUID, out _));
            Assert.False(queue.TryFindJob(replacedUUID, out _));
            Assert.False(queue.TryCancel(replacedUUID, out _));
        }

        // Two tabs, or a resend, starting one folder at the same moment under different UUIDs: the
        // check for a running scan and the creation of the job are one step, so one job runs
        [Fact]
        public async Task EnqueueAsync_StartsOfOneFolderUnderDifferentUUIDsAtOnce_CreateOneJob()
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
