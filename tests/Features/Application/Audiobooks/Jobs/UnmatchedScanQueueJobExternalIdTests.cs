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
        // Absolute on every host (a Windows path too): only then does a start resolve the folder's
        // semantics, where the concurrent-start tests hold their starts together
        private static readonly string AbsoluteRootFolderPath = FileUtils.GetAbsolutePath("concurrent-starts-root");

        [Fact]
        public async Task EnqueueAsync_AJobExternalId_TheJobHasItsOwnId_FoundAndCanceledByTheExternalIdOnly()
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();

            var runsAs = (await queue.EnqueueAsync(RootFolderPath, jobExternalId)).JobExternalId;

            // Answered with the job's external id, never its id
            Assert.Equal(jobExternalId, runsAs);
            Assert.True(queue.TryFindJob(jobExternalId, out var byExternalId));
            var jobId = byExternalId!.Id;
            Assert.NotEqual(jobExternalId, jobId);
            // The server's id never leaves it: what clients send never finds a job by it
            Assert.False(queue.TryFindJob(jobId, out _));
            // A cancel by it is a cancel of an id no job has: the job is left as it is
            queue.Cancel(jobId);
            Assert.Equal(UnmatchedScanStatus.Queued, byExternalId.Snapshot().Status);
            Assert.False(queue.TryGetJob(jobExternalId, out _));
            Assert.True(queue.Reader.TryRead(out var queued));
            Assert.Equal(jobId, queued.Id);
        }

        [Theory]
        [InlineData(UnmatchedScanStatus.Queued)]
        public async Task EnqueueAsync_SameUUIDAndFolderAgain_ReturnsTheSameJobWithoutRunningItTwice(string status)
        {
            var queue = CreateQueue();
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            if (status != UnmatchedScanStatus.Queued) queue.UpdateJob(jobId, status, new List<UnmatchedFileResult>());

            var again = (await queue.EnqueueAsync(RootFolderPath, jobExternalId)).JobExternalId;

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
        [InlineData(UnmatchedScanStatus.Queued)]
        [InlineData(UnmatchedScanStatus.Processing)]
        public async Task EnqueueAsync_AnotherUUIDWhileTheFolderIsScanned_JoinsThatScan(string runningStatus)
        {
            var queue = CreateQueue();
            var runningExternalId = Guid.NewGuid();
            var running = await queue.EnqueueJobIdAsync(RootFolderPath, runningExternalId);
            if (runningStatus == UnmatchedScanStatus.Processing) queue.UpdateJob(running, UnmatchedScanStatus.Processing);
            var joiningExternalId = Guid.NewGuid();

            var runsAs = (await queue.EnqueueAsync(RootFolderPath, joiningExternalId)).JobExternalId;

            Assert.Equal(runningExternalId, runsAs);
            Assert.Equal(1, QueuedCount(queue));
            // The joining start's id is kept as an id of the scan it joined
            Assert.True(queue.TryFindJob(joiningExternalId, out var found));
            Assert.Equal(runningExternalId, found!.JobExternalId);
        }

        // Pins the join loop's check of the candidate's status under the job's lock, against a write to
        // that job from elsewhere (the worker's UpdateJob or ForceFailed end a job under its lock only,
        // without the gate). The real Cancel takes the gate first, so it can never interleave here: the
        // test writes the status itself, as the worker would
        [Fact]
        public async Task EnqueueAsync_TheFolderScanEndedMeanwhileUnderItsLock_StartsANewJobInsteadOfJoiningIt()
        {
            using var startArrived = new ManualResetEventSlim();
            using var resolutionReleased = new ManualResetEventSlim();
            // Set once the held resolution has answered: from then on the start runs to the job's lock
            using var resolutionAnswered = new ManualResetEventSlim();
            var resolutions = 0;
            var resolver = new Mock<IFileSystemSemanticsResolver>();
            resolver
                .Setup(semanticsResolver => semanticsResolver.ResolveAsync(
                    It.IsAny<string>(),
                    It.IsAny<FileSystemCaseSensitivityMode>(),
                    It.IsAny<CancellationToken>()))
                .Returns(() =>
                {
                    // The first start (the running job) goes through. The second is held on its own
                    // thread, then answered there at once: the rest of its start runs on that thread,
                    // which the test watches (an answer finished from elsewhere could let the start go
                    // on, on another thread)
                    if (Interlocked.Increment(ref resolutions) == 1)
                        return ValueTask.FromException<FileSystemSemanticsResolution>(new IOException("no semantics in this test"));
                    startArrived.Set();
                    resolutionReleased.Wait(HeldAtMost);
                    resolutionAnswered.Set();
                    return ValueTask.FromException<FileSystemSemanticsResolution>(new IOException("no semantics in this test"));
                });
            var queue = new UnmatchedScanQueueService(NullLogger<UnmatchedScanQueueService>.Instance, resolver.Object);
            // An absolute path on this host: only then does a start resolve the folder's semantics
            var rootFolderPath = FileUtils.GetAbsolutePath("ended-meanwhile-root");
            var runningJobId = await queue.EnqueueJobIdAsync(rootFolderPath, Guid.NewGuid());
            queue.UpdateJob(runningJobId, UnmatchedScanStatus.Processing);
            Assert.True(queue.TryGetJob(runningJobId, out var runningJob));

            // The new start, on a thread of the test's own, is past its expiry check, about to look
            // for a running scan of the folder
            var startedExternalId = Guid.NewGuid();
            var startReturned = new TaskCompletionSource<Task<UnmatchedScanStartResult>>(TaskCreationOptions.RunContinuationsAsynchronously);
            var startThread = new Thread(() => startReturned.SetResult(queue.EnqueueAsync(rootFolderPath, startedExternalId)));
            startThread.Start();
            Assert.True(startArrived.Wait(HeldAtMost), "The start never asked for the folder's semantics.");
            using var endHeld = new ManualResetEventSlim();
            using var endReleased = new ManualResetEventSlim();
            var endWrite = Task.Factory.StartNew(
                () =>
                {
                    lock (runningJob!)
                    {
                        endHeld.Set();
                        endReleased.Wait(TimeSpan.FromSeconds(30));
                        // What the worker's write does to the job under its lock only (the queue's own Cancel
                        // takes the start's gate first, so it can't run while this holds the job's lock)
                        runningJob.CompletedAt = DateTime.UtcNow;
                        runningJob.Status = UnmatchedScanStatus.Completed;
                    }
                },
                CancellationToken.None,
                TaskCreationOptions.LongRunning,
                TaskScheduler.Default);
            Assert.True(endHeld.Wait(HeldAtMost));
            // The start goes on: it is seen blocked on the job's lock, held by the write, before the
            // write goes on (never a guess at how long that takes)
            resolutionReleased.Set();
            // Waiting before then would see the thread still waiting for its release
            Assert.True(resolutionAnswered.Wait(HeldAtMost), "The held resolution never answered.");
            await ThreadObservation.WaitUntilBlockedAsync(startThread, "The start on the job's lock");
            endReleased.Set();
            await endWrite.WaitAsync(HeldAtMost);
            var start = await startReturned.Task.WaitAsync(HeldAtMost);
            var runsAs = (await start.WaitAsync(HeldAtMost)).JobExternalId;

            // Its own new job, never the scan that ended at that moment
            Assert.Equal(startedExternalId, runsAs);
            Assert.Equal(UnmatchedScanStatus.Completed, runningJob!.Snapshot().Status);
        }

        // How long the test waits for each step of the race it sets up
        private static readonly TimeSpan HeldAtMost = TimeSpan.FromSeconds(5);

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
                .Select(_ => Task.Run(() => queue.EnqueueAsync(AbsoluteRootFolderPath, jobExternalId))));

            Assert.Single(ids.Distinct());
            Assert.Equal(1, QueuedCount(queue));
        }

        [Fact]
        public async Task TryFindJob_AJobRemovedOrReplaced_IsNoLongerFoundByItsUUID()
        {
            var queue = CreateQueue();
            var expiredUUID = Guid.NewGuid();
            var expired = await queue.EnqueueJobIdAsync("/library/expired", expiredUUID);
            queue.UpdateJob(expired, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            Assert.True(queue.TryGetJob(expired, out var expiredJob));
            expiredJob!.CompletedAt = DateTime.UtcNow.AddHours(-2);
            var replacedUUID = Guid.NewGuid();
            var replaced = await queue.EnqueueJobIdAsync(RootFolderPath, replacedUUID);
            queue.UpdateJob(replaced, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
            var newer = await queue.EnqueueAsync(RootFolderPath);

            queue.UpdateJob(newer, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());

            Assert.False(queue.TryFindJob(expiredUUID, out _));
            Assert.False(queue.TryFindJob(replacedUUID, out _));
            // An id the server has a record of: a cancel by it answers that record, no job comes back
            Assert.Equal(UnmatchedScanStatus.Replaced, queue.Cancel(replacedUUID));
            Assert.False(queue.TryFindJob(replacedUUID, out _));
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
                    Task.Run(() => queue.EnqueueAsync(AbsoluteRootFolderPath, startedExternalId))));

                var oneJob = Assert.Single(runsAs.Select(answer => answer.JobExternalId).Distinct());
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
