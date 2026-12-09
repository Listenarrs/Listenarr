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
    // Jobs live in memory: an ended job is kept one hour, and a folder keeps only the results of its
    // latest completed scan, the only ones the page can show
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueRetentionTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueRetentionTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";

        [Fact]
        public async Task TryGetJob_AJobThatEndedOverAnHourAgo_IsRemovedWithoutWaitingForANewScan()
        {
            var queue = CreateQueue();
            var jobId = await CompletedJobAsync(queue, RootFolderPath);
            EndedAgo(queue, jobId, TimeSpan.FromHours(2));

            Assert.False(queue.TryGetJob(jobId, out _));
            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public async Task TryGetLastJobForPath_AJobThatEndedOverAnHourAgo_IsRemoved()
        {
            var queue = CreateQueue();
            var jobId = await CompletedJobAsync(queue, RootFolderPath);
            EndedAgo(queue, jobId, TimeSpan.FromHours(2));

            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public async Task TryGetJob_AJobThatEndedLessThanAnHourAgo_IsKept()
        {
            var queue = CreateQueue();
            var jobId = await CompletedJobAsync(queue, RootFolderPath);
            EndedAgo(queue, jobId, TimeSpan.FromMinutes(30));

            Assert.True(queue.TryGetJob(jobId, out _));
            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public async Task ExpiresAt_IsAnHourAfterTheJobEnded_AndNoneWhileItRuns()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);
            Assert.True(queue.TryGetJob(jobId, out var job));
            Assert.Null(job!.ExpiresAt);
            queue.UpdateJob(jobId, "Processing");
            Assert.Null(job.ExpiresAt);

            queue.UpdateJob(jobId, "Failed", error: "boom");

            Assert.Equal(job.CompletedAt!.Value + TimeSpan.FromHours(1), job.ExpiresAt);
        }

        // A job is finalised under its lock: status first, then its end time. A purge reading it in
        // between must not take its enqueue time for its end and remove a scan that just completed
        [Fact]
        public async Task ExpiresAt_NoneUntilTheJobHasItsEndTime_EvenForAJobEnqueuedLongAgo()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);
            Assert.True(queue.TryGetJob(jobId, out var job));
            job!.EnqueuedAt = DateTime.UtcNow.AddHours(-2);
            job.Status = "Completed";

            Assert.Null(job.ExpiresAt);
            Assert.True(queue.TryGetJob(jobId, out _));
        }

        // A job is updated under its lock, field by field: a reader takes one copy under the same
        // lock, never half an update (Completed without its results)
        [Fact]
        public async Task Snapshot_WaitsForAnUpdateInProgress_AndSeesAllOfIt()
        {
            var job = new UnmatchedScanJob { RootFolderPath = RootFolderPath, Status = "Processing" };
            Task<UnmatchedScanJobSnapshot> read;
            lock (job)
            {
                job.CompletedAt = DateTime.UtcNow;
                job.Status = "Completed";
                read = Task.Run(job.Snapshot);
                Assert.False(read.Wait(TimeSpan.FromMilliseconds(200)));
                job.Results = [new UnmatchedFileResult { FullPath = $"{RootFolderPath}/book.m4b" }];
            }

            var snapshot = await read.WaitAsync(TimeSpan.FromSeconds(5));

            Assert.Equal("Completed", snapshot.Status);
            Assert.Single(snapshot.Results!);
            Assert.NotNull(snapshot.ExpiresAt);
        }

        [Theory]
        [InlineData(59, true)]
        [InlineData(61, false)]
        public async Task TryGetJob_KeepsAJobUntilItsExpiresAt(int minutesAgo, bool kept)
        {
            var queue = CreateQueue();
            var jobId = await CompletedJobAsync(queue, RootFolderPath);
            var job = EndedAgo(queue, jobId, TimeSpan.FromMinutes(minutesAgo));

            Assert.Equal(kept, job.ExpiresAt > DateTime.UtcNow);
            Assert.Equal(kept, queue.TryGetJob(jobId, out _));
        }

        [Fact]
        public async Task UpdateJob_ANewerScanOfTheFolderCompletes_TheOlderJobIsDropped()
        {
            var queue = CreateQueue();
            var older = await CompletedJobAsync(queue, RootFolderPath);
            var otherFolder = await CompletedJobAsync(queue, "/library/other");

            var newer = await CompletedJobAsync(queue, RootFolderPath);

            Assert.False(queue.TryGetJob(older, out _));
            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out var last));
            Assert.Equal(newer, last!.Id);
            Assert.True(queue.TryGetJob(otherFolder, out _));
        }

        [Theory]
        [InlineData("Failed")]
        [InlineData("Canceled")]
        public async Task UpdateJob_ANewerScanThatDoesNotComplete_KeepsTheFolderResults(string ending)
        {
            var queue = CreateQueue();
            var older = await CompletedJobAsync(queue, RootFolderPath);
            var newer = await queue.EnqueueAsync(RootFolderPath);

            if (ending == "Canceled") queue.TryCancel(newer, out _);
            else queue.UpdateJob(newer, "Failed", error: "boom");

            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out var last));
            Assert.Equal(older, last!.Id);
            Assert.NotEmpty(last.Results!);
        }

        private static async Task<Guid> CompletedJobAsync(UnmatchedScanQueueService queue, string path)
        {
            var jobId = await queue.EnqueueAsync(path);
            queue.UpdateJob(
                jobId,
                "Completed",
                new List<UnmatchedFileResult> { new() { FullPath = $"{path}/book.m4b" } });
            return jobId;
        }

        private static UnmatchedScanJob EndedAgo(UnmatchedScanQueueService queue, Guid jobId, TimeSpan age)
        {
            Assert.True(queue.TryGetJob(jobId, out var job));
            job!.CompletedAt = DateTime.UtcNow - age;
            return job;
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            new(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
