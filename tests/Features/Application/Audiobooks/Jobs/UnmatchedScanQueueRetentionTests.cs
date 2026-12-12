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
        // Past the one hour an ended job is kept
        private const int ExpiredMinutesAgo = 61;

        [Fact]
        public async Task TryGetLastJobForPath_AJobThatEndedOverAnHourAgo_IsRemoved()
        {
            var queue = CreateQueue();
            var jobId = await CompletedJobAsync(queue, RootFolderPath);
            EndedAgo(queue, jobId, TimeSpan.FromHours(2));

            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public async Task ExpiresAt_IsAnHourAfterTheJobEnded_AndNoneWhileItRuns()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);
            Assert.True(queue.TryGetJob(jobId, out var job));
            Assert.Null(job!.ExpiresAt);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);
            Assert.Null(job.ExpiresAt);

            queue.UpdateJob(jobId, UnmatchedScanStatus.Failed, error: "boom");

            Assert.Equal(job.CompletedAt!.Value + TimeSpan.FromHours(1), job.ExpiresAt);
        }

        // A job is updated under its lock, field by field: a reader takes one copy under the same
        // lock, never half an update (Completed without its results)
        [Fact]
        public async Task Snapshot_WaitsForAnUpdateInProgress_AndSeesAllOfIt()
        {
            var job = new UnmatchedScanJob { RootFolderPath = RootFolderPath, Status = UnmatchedScanStatus.Processing };
            using var update = new HalfDoneUpdate(job, () =>
                job.Results = [new UnmatchedFileResult { FullPath = $"{RootFolderPath}/book.m4b" }]);
            await update.Started;

            UnmatchedScanJobSnapshot? snapshot = null;
            var reader = new Thread(() => snapshot = job.Snapshot());
            reader.Start();
            // Seen waiting on a contended lock (the job's, which the update holds) before the update
            // is finished; the asserts below prove it saw the whole update
            await ThreadObservation.WaitUntilBlockedAsync(reader, "The snapshot read");
            await update.FinishAsync();
            Assert.True(reader.Join(TimeSpan.FromSeconds(5)));

            Assert.Equal(UnmatchedScanStatus.Completed, snapshot!.Status);
            Assert.Single(snapshot.Results!);
            Assert.NotNull(snapshot.ExpiresAt);
        }

        [Theory]
        [InlineData(59, true)]
        [InlineData(61, false)]
        public async Task TryGetJob_KeepsAJobUntilItsExpiresAt_WithoutWaitingForANewScan(int minutesAgo, bool kept)
        {
            var queue = CreateQueue();
            var jobId = await CompletedJobAsync(queue, RootFolderPath);
            var job = EndedAgo(queue, jobId, TimeSpan.FromMinutes(minutesAgo));

            Assert.Equal(kept, job.ExpiresAt > DateTime.UtcNow);
            Assert.Equal(kept, queue.TryGetJob(jobId, out _));
        }

        // Purged on any access: a cancel of an expired job finds no job, as its status does, but a
        // record: the page is answered what became of the job, nothing is canceled
        [Fact]
        public async Task Cancel_AJobPastItsExpiresAt_FindsNoJobAndAnswersItsRecord()
        {
            var queue = CreateQueue();
            var jobId = await CompletedJobAsync(queue, RootFolderPath);
            var job = EndedAgo(queue, jobId, TimeSpan.FromMinutes(ExpiredMinutesAgo));
            var jobExternalId = job.Snapshot().JobExternalId;

            Assert.Equal(UnmatchedScanStatus.Expired, queue.Cancel(jobExternalId));

            Assert.False(queue.TryFindJob(jobExternalId, out _));
            Assert.False(queue.Stopped.TryRead(out _));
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
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task UpdateJob_ANewerScanThatDoesNotComplete_KeepsTheFolderResults(string ending)
        {
            var queue = CreateQueue();
            var older = await CompletedJobAsync(queue, RootFolderPath);
            var newer = await queue.EnqueueAsync(RootFolderPath);

            if (ending == UnmatchedScanStatus.Canceled) queue.TryCancelById(newer, out _);
            else queue.UpdateJob(newer, UnmatchedScanStatus.Failed, error: "boom");

            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out var last));
            Assert.Equal(older, last!.Id);
            Assert.NotEmpty(last.Results!);
        }

        // An hour is the normal retention, but starts and cancels in a loop make ended jobs faster than an
        // hour removes them: past the cap the oldest ended job is dropped as the purge drops it
        [Fact]
        public async Task EnqueueAsync_PastTheCapOfEndedJobs_DropsTheOldestEndedJobToItsRecord_AndNeverAnActiveOne()
        {
            var queue = CreateQueue();
            var activeExternalId = Guid.NewGuid();
            await queue.EnqueueAsync("/library/still-running", activeExternalId);
            var oldestEndedExternalId = Guid.NewGuid();
            await EndedJobAsync(queue, "/library/ended-0", oldestEndedExternalId);
            var nextEndedExternalId = Guid.NewGuid();
            await EndedJobAsync(queue, "/library/ended-1", nextEndedExternalId);
            for (var ended = 2; ended <= UnmatchedScanQueueService.MaxEndedJobs; ended++)
                await EndedJobAsync(queue, $"/library/ended-{ended}", Guid.NewGuid());
            Assert.True(queue.TryFindJob(oldestEndedExternalId, out _));

            await queue.EnqueueAsync("/library/one-more", Guid.NewGuid());

            Assert.False(queue.TryFindJob(oldestEndedExternalId, out _));
            Assert.True(queue.TryFindRecord(oldestEndedExternalId, out var record));
            Assert.Equal(UnmatchedScanStatus.Expired, record!.Status);
            Assert.True(queue.TryFindJob(nextEndedExternalId, out _));
            Assert.True(queue.TryFindJob(activeExternalId, out var active));
            Assert.Equal(UnmatchedScanStatus.Queued, active!.Snapshot().Status);
        }

        private static async Task EndedJobAsync(UnmatchedScanQueueService queue, string path, Guid jobExternalId)
        {
            var jobId = await queue.EnqueueJobIdAsync(path, jobExternalId);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Completed, new List<UnmatchedFileResult>());
        }

        private static async Task<Guid> CompletedJobAsync(UnmatchedScanQueueService queue, string path)
        {
            var jobId = await queue.EnqueueAsync(path);
            queue.UpdateJob(
                jobId,
                UnmatchedScanStatus.Completed,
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
