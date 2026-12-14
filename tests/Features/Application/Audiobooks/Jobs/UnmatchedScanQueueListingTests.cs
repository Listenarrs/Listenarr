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
using System.Reflection;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    // What the server holds, listed for a page that did not start the scans: queued, running and ended
    // jobs of every folder, newest first, each read as one snapshot under the enqueue gate
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueListingTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueListingTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string OtherFolderPath = "/library/other";
        private static readonly TimeSpan HeldAtMost = TimeSpan.FromSeconds(5);
        private static readonly DateTime Start = new(2026, 12, 12, 8, 0, 0, DateTimeKind.Utc);

        [Fact]
        public void ListJobs_NothingHeld_IsEmpty()
        {
            Assert.Empty(CreateQueue().ListJobs());
        }

        [Fact]
        public async Task ListJobs_ActiveAndEndedJobsOfEveryFolder_ListsEachWithItsFields_NewestFirst()
        {
            var clock = new SteppingClock(Start);
            var queue = CreateQueue(clock);
            var completed = await StartedAsync(queue, clock, OtherFolderPath);
            queue.UpdateJob(
                JobId(queue, completed),
                UnmatchedScanStatus.Completed,
                [new UnmatchedFileResult(), new UnmatchedFileResult()]);
            var failed = await StartedAsync(queue, clock, "/library/failed");
            queue.UpdateJob(
                JobId(queue, failed),
                UnmatchedScanStatus.Failed,
                error: "boom",
                errorReason: UnmatchedScanFailureReason.FolderChanged);
            var canceled = await StartedAsync(queue, clock, "/library/canceled");
            queue.Cancel(canceled);
            var running = await StartedAsync(queue, clock, RootFolderPath);
            queue.UpdateJob(JobId(queue, running), UnmatchedScanStatus.Processing);

            var listed = queue.ListJobs();

            Assert.Equal([running, canceled, failed, completed], listed.Select(job => job.JobExternalId));
            var runningListing = listed[0];
            Assert.Equal(RootFolderPath, runningListing.RootFolderPath);
            Assert.Equal(UnmatchedScanStatus.Processing, runningListing.Status);
            Assert.Null(runningListing.CompletedAt);
            Assert.Null(runningListing.ExpiresAt);
            Assert.Null(runningListing.ItemCount);
            Assert.Null(runningListing.ErrorReason);
            Assert.Null(runningListing.BlockedBy);
            Assert.Equal(UnmatchedScanStatus.Canceled, listed[1].Status);
            Assert.NotNull(listed[1].CompletedAt);
            Assert.Equal(listed[1].CompletedAt + UnmatchedScanJob.RetainedFor, listed[1].ExpiresAt);
            Assert.Equal(UnmatchedScanStatus.Failed, listed[2].Status);
            Assert.Equal(UnmatchedScanFailureReason.FolderChanged, listed[2].ErrorReason);
            Assert.Null(listed[2].ItemCount);
            Assert.Equal(UnmatchedScanStatus.Completed, listed[3].Status);
            Assert.Equal(2, listed[3].ItemCount);
            Assert.Null(listed[3].ErrorReason);
            // The first start, a minute after the clock began (see StartedAsync)
            Assert.Equal(Start + TimeSpan.FromMinutes(1), listed[3].EnqueuedAt);
        }

        // The clock may stand still between two starts: the order the queue took them in decides
        [Fact]
        public async Task ListJobs_JobsEnqueuedAtTheSameInstant_ListsTheLastStartedFirst()
        {
            var queue = CreateQueue(new SteppingClock(Start));
            var first = (await queue.EnqueueAsync("/library/a", Guid.NewGuid())).JobExternalId;
            var second = (await queue.EnqueueAsync("/library/b", Guid.NewGuid())).JobExternalId;
            var third = (await queue.EnqueueAsync("/library/c", Guid.NewGuid())).JobExternalId;

            Assert.Equal([third, second, first], queue.ListJobs().Select(job => job.JobExternalId));
        }

        // A failure the worker could not explain is told as the status answer tells it
        [Fact]
        public async Task ListJobs_AFailedJobWithoutReason_ListsTheGenericFailureReason()
        {
            var queue = CreateQueue();
            var failed = (await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid())).JobExternalId;
            queue.UpdateJob(JobId(queue, failed), UnmatchedScanStatus.Failed, error: "boom");

            Assert.Equal(UnmatchedScanFailureReason.ScanFailed, Assert.Single(queue.ListJobs()).ErrorReason);
        }

        [Fact]
        public async Task ListJobs_AQueuedJob_NamesTheJobItWaitsBehind_AndNoOtherJobDoes()
        {
            var clock = new SteppingClock(Start);
            var queue = CreateQueue(clock);
            var running = await StartedAsync(queue, clock, OtherFolderPath);
            queue.UpdateJob(JobId(queue, running), UnmatchedScanStatus.Processing);
            var queued = await StartedAsync(queue, clock, RootFolderPath);
            var done = await StartedAsync(queue, clock, "/library/done");
            queue.UpdateJob(JobId(queue, done), UnmatchedScanStatus.Completed, []);

            var listed = queue.ListJobs().ToDictionary(job => job.JobExternalId);

            Assert.Equal(UnmatchedScanStatus.Queued, listed[queued].Status);
            Assert.Equal(OtherFolderPath, listed[queued].BlockedBy!.RootFolderPath);
            Assert.Null(listed[running].BlockedBy);
            Assert.Null(listed[done].BlockedBy);
        }

        // The jobs the server dropped are records, and records are not listed
        [Fact]
        public async Task ListJobs_ReplacedAndExpiredJobs_AreNotListed()
        {
            var clock = new SteppingClock(Start);
            var queue = CreateQueue(clock);
            var replaced = await StartedAsync(queue, clock, RootFolderPath);
            queue.UpdateJob(JobId(queue, replaced), UnmatchedScanStatus.Completed, []);
            var current = await StartedAsync(queue, clock, RootFolderPath);
            queue.UpdateJob(JobId(queue, current), UnmatchedScanStatus.Completed, []);

            Assert.Equal([current], queue.ListJobs().Select(job => job.JobExternalId));
            Assert.True(queue.TryFindRecord(replaced, out _));

            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromMinutes(1));

            Assert.Empty(queue.ListJobs());
            Assert.True(queue.TryFindRecord(current, out _));
        }

        [Fact]
        public async Task ListJobs_ACanceledJobAndTheNewScanOfItsFolder_ListsTheNewScanOnly()
        {
            var clock = new SteppingClock(Start);
            var queue = CreateQueue(clock);
            var canceled = await StartedAsync(queue, clock, RootFolderPath);
            queue.Cancel(canceled);
            var newer = await StartedAsync(queue, clock, RootFolderPath);

            Assert.Equal([newer], queue.ListJobs().Select(job => job.JobExternalId));
        }

        // Read under the gate, as every reader of the held jobs: a start in the middle of making its job
        // is never half seen. The test holds the gate itself and watches the listing wait for it (the
        // purge that opens the listing takes the gate too, so this does not tell that purge from the
        // read's own lock; nothing observable does: the read only needs the gate for FindBlockerAhead)
        [Fact]
        public async Task ListJobs_WhileAStartHoldsTheGate_WaitsForIt()
        {
            var queue = CreateQueue();
            await queue.EnqueueAsync(RootFolderPath, Guid.NewGuid());
            var gate = typeof(UnmatchedScanQueueService)
                .GetField("_enqueueGate", BindingFlags.Instance | BindingFlags.NonPublic)!
                .GetValue(queue)!;
            using var gateHeld = new ManualResetEventSlim();
            using var gateReleased = new ManualResetEventSlim();
            var holder = Task.Factory.StartNew(
                () =>
                {
                    lock (gate)
                    {
                        gateHeld.Set();
                        gateReleased.Wait(HeldAtMost);
                    }
                },
                CancellationToken.None,
                TaskCreationOptions.LongRunning,
                TaskScheduler.Default);
            Assert.True(gateHeld.Wait(HeldAtMost));
            var listed = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
            var listing = new Thread(() => listed.SetResult(queue.ListJobs().Count));
            listing.Start();

            await ThreadObservation.WaitUntilBlockedAsync(listing, "The listing on the enqueue gate");
            Assert.False(listed.Task.IsCompleted);
            gateReleased.Set();

            Assert.Equal(1, await listed.Task.WaitAsync(HeldAtMost));
            await holder;
        }

        // Gate, then job: starts, worker writes and listings at once finish (a listing taking a job's lock
        // before the gate would deadlock with a start) and each listing is whole
        [Fact]
        public async Task ListJobs_AmidStartsAndWorkerWrites_NeverDeadlocks_AndEachListingIsWhole()
        {
            var queue = CreateQueue();
            var stop = new CancellationTokenSource();
            // The writers start only once the listing has made a round: on a loaded runner the listing task can start
            // after the 200 starts are done, and a test that listened to nothing guarded nothing
            var listingRunning = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var listings = Task.Run(() =>
            {
                var rounds = 0;
                do
                {
                    foreach (var job in queue.ListJobs())
                    {
                        // Completed means its end time, expiry and count are there: never read half way
                        if (job.Status != UnmatchedScanStatus.Completed) continue;
                        Assert.NotNull(job.CompletedAt);
                        Assert.NotNull(job.ExpiresAt);
                        Assert.NotNull(job.ItemCount);
                    }

                    rounds++;
                    listingRunning.TrySetResult();
                }
                while (!stop.IsCancellationRequested);

                return rounds;
            });
            await listingRunning.Task.WaitAsync(HeldAtMost);
            var writers = Enumerable.Range(0, 4).Select(writer => Task.Run(async () =>
            {
                for (var start = 0; start < 50; start++)
                {
                    var jobExternalId = (await queue.EnqueueAsync($"/library/{writer}-{start}", Guid.NewGuid())).JobExternalId;
                    var jobId = JobId(queue, jobExternalId);
                    queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);
                    queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, []);
                }
            })).ToArray();

            await Task.WhenAll(writers).WaitAsync(TimeSpan.FromSeconds(30));
            await stop.CancelAsync();

            Assert.True(await listings.WaitAsync(HeldAtMost) > 0);
            Assert.Equal(4 * 50, queue.ListJobs().Count);
        }

        private static async Task<Guid> StartedAsync(UnmatchedScanQueueService queue, SteppingClock clock, string path)
        {
            // Each start a minute after the one before: the listing's order is told by the clock
            clock.Advance(TimeSpan.FromMinutes(1));
            return (await queue.EnqueueAsync(path, Guid.NewGuid())).JobExternalId;
        }

        private static Guid JobId(UnmatchedScanQueueService queue, Guid jobExternalId)
        {
            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            return job!.Id;
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider? clock = null) =>
            new(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);

        // A clock the test moves, so no test waits for an hour to pass
        private sealed class SteppingClock(DateTime start) : TimeProvider
        {
            private DateTime _now = start;

            public void Advance(TimeSpan by) => _now += by;

            public override DateTimeOffset GetUtcNow() => new(_now, TimeSpan.Zero);
        }
    }
}
