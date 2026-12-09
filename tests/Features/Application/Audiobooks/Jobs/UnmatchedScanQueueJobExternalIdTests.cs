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
    [Trait("Name", "UnmatchedScanQueueJobExternalIdTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueJobExternalIdTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";

        [Fact]
        public async Task EnqueueAsync_AJobExternalId_TheJobHasItsOwnId_FoundAndCanceledByTheExternalIdOnly()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();

            var jobId = await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            Assert.NotEqual(jobExternalId, jobId);
            Assert.True(queue.TryFindJob(jobExternalId, out var byExternalId));
            Assert.Equal(jobId, byExternalId!.Id);
            // The server's id never leaves it: what clients send never finds a job by it
            Assert.False(queue.TryFindJob(jobId, out _));
            Assert.False(queue.TryCancel(jobId, out _));
            Assert.False(queue.TryGetJob(jobExternalId, out _));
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
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueAsync(RootFolderPath, jobExternalId);
            if (status != "Queued") queue.UpdateJob(jobId, status, new List<UnmatchedFileResult>());

            var again = await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            Assert.Equal(jobId, again);
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_KnownUUIDForAnotherFolder_IsAConflict()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            await Assert.ThrowsAsync<UnmatchedScanJobExternalIdConflictException>(
                () => queue.EnqueueAsync("/library/other", jobExternalId));

            Assert.Equal(RootFolderPath, queue.TryGetJob(jobId, out var job) ? job!.RootFolderPath : null);
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_UnknownUUIDWhileTheFolderIsScanned_JoinsTheRunningJob_WhichItThenFinds()
        {
            var queue = CreateQueue();
            var running = await queue.EnqueueAsync(RootFolderPath);
            queue.UpdateJob(running, "Processing");
            var jobExternalId = Guid.NewGuid();

            var jobId = await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            Assert.Equal(running, jobId);
            Assert.Equal(1, QueuedCount(queue));
            Assert.True(queue.TryFindJob(jobExternalId, out var found));
            Assert.Equal(running, found!.Id);
            Assert.True(queue.TryCancel(jobExternalId, out var canceled));
            Assert.Equal(running, canceled!.Id);
            Assert.Equal("Canceled", canceled.Status);
        }

        // The running job is canceled while a new start of its folder is on its way: the start reads
        // the job under its lock, so it never joins it on a status the cancel is changing
        [Fact]
        public async Task EnqueueAsync_TheFolderScanCanceledMeanwhile_StartsANewJobInsteadOfJoiningIt()
        {
            var startArrived = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var startGoesOn = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var resolutions = 0;
            var resolver = new Mock<IFileSystemSemanticsResolver>();
            resolver
                .Setup(semanticsResolver => semanticsResolver.ResolveAsync(
                    It.IsAny<string>(),
                    It.IsAny<FileSystemCaseSensitivityMode>(),
                    It.IsAny<CancellationToken>()))
                .Returns(() =>
                {
                    // The first start (the running job) goes through; the second waits for the test
                    if (Interlocked.Increment(ref resolutions) == 1)
                        return ValueTask.FromException<FileSystemSemanticsResolution>(new IOException("no semantics in this test"));
                    startArrived.TrySetResult();
                    return new ValueTask<FileSystemSemanticsResolution>(
                        startGoesOn.Task.ContinueWith<FileSystemSemanticsResolution>(
                            _ => throw new IOException("no semantics in this test"),
                            TaskScheduler.Default));
                });
            var queue = new UnmatchedScanQueueService(NullLogger<UnmatchedScanQueueService>.Instance, resolver.Object);
            // An absolute path on this host: only then does a start resolve the folder's semantics
            var rootFolderPath = FileUtils.GetAbsolutePath("canceled-meanwhile-root");
            var runningJobId = await queue.EnqueueAsync(rootFolderPath, Guid.NewGuid());
            queue.UpdateJob(runningJobId, "Processing");
            Assert.True(queue.TryGetJob(runningJobId, out var runningJob));

            // The new start is past its expiry check, about to look for a running scan of the folder
            var start = Task.Run(() => queue.EnqueueAsync(rootFolderPath, Guid.NewGuid()));
            await startArrived.Task.WaitAsync(TimeSpan.FromSeconds(5));
            using var cancelHeld = new ManualResetEventSlim();
            using var cancelReleased = new ManualResetEventSlim();
            var cancel = Task.Factory.StartNew(
                () =>
                {
                    lock (runningJob!)
                    {
                        cancelHeld.Set();
                        cancelReleased.Wait(TimeSpan.FromSeconds(30));
                        Assert.True(queue.TryCancelById(runningJobId, out _));
                    }
                },
                CancellationToken.None,
                TaskCreationOptions.LongRunning,
                TaskScheduler.Default);
            Assert.True(cancelHeld.Wait(TimeSpan.FromSeconds(5)));
            startGoesOn.SetResult();
            // Let the start reach the job while the cancel holds it
            await Task.Delay(StartReachesTheJobMilliseconds);
            cancelReleased.Set();
            await cancel.WaitAsync(TimeSpan.FromSeconds(5));
            var startedJobId = await start.WaitAsync(TimeSpan.FromSeconds(5));

            Assert.NotEqual(runningJobId, startedJobId);
            Assert.Equal("Canceled", runningJob!.Snapshot().Status);
        }

        private const int StartReachesTheJobMilliseconds = 300;

        // Each start joining a running scan adds its external id: at most 10 per job, so a client
        // sending starts in a loop can't grow it; the same start sent again still finds its job
        [Fact]
        public async Task EnqueueAsync_TheEleventhStartJoiningARunningScan_IsRefused()
        {
            var queue = CreateQueue();
            var firstJobExternalId = Guid.NewGuid();
            var runningJobId = await queue.EnqueueAsync(RootFolderPath, firstJobExternalId);
            queue.UpdateJob(runningJobId, "Processing");
            for (var joiningStart = 1; joiningStart < 10; joiningStart++)
                Assert.Equal(runningJobId, await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid()));

            await Assert.ThrowsAsync<UnmatchedScanTooManyStartsException>(
                () => queue.EnqueueAsync(RootFolderPath, Guid.NewGuid()));

            Assert.True(queue.TryGetJob(runningJobId, out var runningJob));
            Assert.Equal(10, runningJob!.Snapshot().JobExternalIds.Count);
            Assert.Equal(runningJobId, await queue.EnqueueAsync(RootFolderPath, firstJobExternalId));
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
            var jobExternalId = Guid.NewGuid();

            var ids = await Task.WhenAll(Enumerable.Range(0, 32)
                .Select(_ => Task.Run(() => queue.EnqueueAsync(RootFolderPath, jobExternalId))));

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
                // As many as one job takes
                const int starts = UnmatchedScanQueueService.MaxJobExternalIds;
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
