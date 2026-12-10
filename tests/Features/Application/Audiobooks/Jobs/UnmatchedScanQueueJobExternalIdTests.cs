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

            var runsAs = await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            // Answered with the job's external id, never its id
            Assert.Equal(jobExternalId, runsAs);
            Assert.True(queue.TryFindJob(jobExternalId, out var byExternalId));
            var jobId = byExternalId!.Id;
            Assert.NotEqual(jobExternalId, jobId);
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
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            if (status != "Queued") queue.UpdateJob(jobId, status, new List<UnmatchedFileResult>());

            var again = await queue.EnqueueAsync(RootFolderPath, jobExternalId);

            Assert.Equal(jobExternalId, again);
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task EnqueueAsync_KnownUUIDForAnotherFolder_IsAConflict()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);

            await Assert.ThrowsAsync<UnmatchedScanJobExternalIdConflictException>(
                () => queue.EnqueueAsync("/library/other", jobExternalId));

            Assert.Equal(RootFolderPath, queue.TryGetJob(jobId, out var job) ? job!.RootFolderPath : null);
            Assert.Equal(1, QueuedCount(queue));
        }

        // A start of a folder already queued or scanned under another external id joins that scan:
        // answered with its external id, no second job, and its own id never names a job
        [Theory]
        [InlineData("Queued")]
        [InlineData("Processing")]
        public async Task EnqueueAsync_AnotherUUIDWhileTheFolderIsScanned_JoinsThatScan(string runningStatus)
        {
            var queue = CreateQueue();
            var runningExternalId = Guid.NewGuid();
            var running = await queue.EnqueueJobIdAsync(RootFolderPath, runningExternalId);
            if (runningStatus == "Processing") queue.UpdateJob(running, "Processing");
            var joiningExternalId = Guid.NewGuid();

            var runsAs = await queue.EnqueueAsync(RootFolderPath, joiningExternalId);

            Assert.Equal(runningExternalId, runsAs);
            Assert.Equal(1, QueuedCount(queue));
            Assert.False(queue.TryFindJob(joiningExternalId, out _));
        }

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
            var runningJobId = await queue.EnqueueJobIdAsync(rootFolderPath, Guid.NewGuid());
            queue.UpdateJob(runningJobId, "Processing");
            Assert.True(queue.TryGetJob(runningJobId, out var runningJob));

            // The new start is past its expiry check, about to look for a running scan of the folder
            var startedExternalId = Guid.NewGuid();
            var start = Task.Run(() => queue.EnqueueAsync(rootFolderPath, startedExternalId));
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
            var runsAs = await start.WaitAsync(TimeSpan.FromSeconds(5));

            // Its own new job, never the scan canceled at that moment
            Assert.Equal(startedExternalId, runsAs);
            Assert.Equal("Canceled", runningJob!.Snapshot().Status);
        }

        private const int StartReachesTheJobMilliseconds = 300;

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
            var expired = await queue.EnqueueJobIdAsync("/library/expired", expiredUUID);
            queue.UpdateJob(expired, "Completed", new List<UnmatchedFileResult>());
            Assert.True(queue.TryGetJob(expired, out var expiredJob));
            expiredJob!.CompletedAt = DateTime.UtcNow.AddHours(-2);
            var replacedUUID = Guid.NewGuid();
            var replaced = await queue.EnqueueJobIdAsync(RootFolderPath, replacedUUID);
            queue.UpdateJob(replaced, "Completed", new List<UnmatchedFileResult>());
            var newer = await queue.EnqueueAsync(RootFolderPath);

            queue.UpdateJob(newer, "Completed", new List<UnmatchedFileResult>());

            Assert.False(queue.TryFindJob(expiredUUID, out _));
            Assert.False(queue.TryFindJob(replacedUUID, out _));
            Assert.False(queue.TryCancel(replacedUUID, out _));
        }

        // Two browsers starting one folder at the same moment under different external ids: the check
        // for a running scan and the creation of the job are one step, so one job runs and every start
        // is answered with it
        [Fact]
        public async Task EnqueueAsync_StartsOfOneFolderUnderDifferentUUIDsAtOnce_AllRunAsOneJob()
        {
            for (var round = 0; round < ConcurrentStartRounds; round++)
            {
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
                        if (Interlocked.Increment(ref arrived) == ConcurrentStarts) together.TrySetResult();
                        return new ValueTask<FileSystemSemanticsResolution>(
                            together.Task.ContinueWith<FileSystemSemanticsResolution>(
                                _ => throw new IOException("no semantics in this test"),
                                TaskScheduler.Default));
                    });
                var queue = new UnmatchedScanQueueService(
                    NullLogger<UnmatchedScanQueueService>.Instance,
                    resolver.Object);
                var startedExternalIds = Enumerable.Range(0, ConcurrentStarts).Select(_ => Guid.NewGuid()).ToArray();

                var runsAs = await Task.WhenAll(startedExternalIds.Select(startedExternalId =>
                    Task.Run(() => queue.EnqueueAsync(RootFolderPath, startedExternalId))));

                var oneJob = Assert.Single(runsAs.Distinct());
                Assert.Contains(oneJob, startedExternalIds);
                Assert.Equal(1, QueuedCount(queue));
            }
        }

        private const int ConcurrentStarts = 16;
        private const int ConcurrentStartRounds = 20;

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
