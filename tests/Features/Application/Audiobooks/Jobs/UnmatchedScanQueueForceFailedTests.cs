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
    // The worker's last resort when a job's Failed write did not go through: the queue fails the job
    // itself, so it never stays active for later starts of its folder to join, and it expires
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueForceFailedTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueForceFailedTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";
        private const string ForcedError = "scan failed";

        [Theory]
        [InlineData(UnmatchedScanStatus.Queued)]
        [InlineData(UnmatchedScanStatus.Processing)]
        public async Task ForceFailed_AnActiveJob_EndsItFailedAndItExpiresAnHourLater(string status)
        {
            var clock = new MovableClock();
            var queue = CreateQueue(clock);
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            if (status == UnmatchedScanStatus.Processing) queue.UpdateJob(jobId, status);

            queue.ForceFailed(jobId, ForcedError, UnmatchedScanFailureReason.ScanFailed);

            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            var snapshot = job!.Snapshot();
            Assert.Equal(UnmatchedScanStatus.Failed, snapshot.Status);
            Assert.Equal(ForcedError, snapshot.Error);
            Assert.Equal(UnmatchedScanFailureReason.ScanFailed, snapshot.ErrorReason);
            Assert.Equal(clock.GetUtcNow().UtcDateTime, snapshot.CompletedAt);
            clock.Advance(UnmatchedScanJob.RetainedFor + TimeSpan.FromSeconds(1));
            Assert.False(queue.TryFindJob(jobExternalId, out _));
        }

        // Ended or canceled meanwhile: that ending stands
        [Theory]
        [InlineData(UnmatchedScanStatus.Completed)]
        [InlineData(UnmatchedScanStatus.Failed)]
        [InlineData(UnmatchedScanStatus.Canceled)]
        public async Task ForceFailed_AJobThatAlreadyEnded_KeepsHowItEnded(string status)
        {
            var queue = CreateQueue(new MovableClock());
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            if (status == UnmatchedScanStatus.Canceled) queue.Cancel(jobExternalId);
            else queue.UpdateJob(jobId, status, new List<UnmatchedFileResult>(), error: "its own error");

            queue.ForceFailed(jobId, ForcedError, UnmatchedScanFailureReason.ScanFailed);

            Assert.True(queue.TryFindJob(jobExternalId, out var job));
            Assert.Equal(status, job!.Snapshot().Status);
            Assert.NotEqual(ForcedError, job.Snapshot().Error);
        }

        [Fact]
        public void ForceFailed_AJobTheQueueDoesNotHave_DoesNothing()
        {
            var queue = CreateQueue(new MovableClock());

            queue.ForceFailed(Guid.NewGuid(), ForcedError, UnmatchedScanFailureReason.ScanFailed);
        }

        // Failed for good: a cancel answers so without handing it over to be announced, and the next
        // start of its folder runs a scan of its own
        [Fact]
        public async Task ForceFailed_TheJob_IsNeitherCanceledNorJoinedAfterwards()
        {
            var queue = CreateQueue(new MovableClock());
            var jobExternalId = Guid.NewGuid();
            var jobId = await queue.EnqueueJobIdAsync(RootFolderPath, jobExternalId);
            queue.UpdateJob(jobId, UnmatchedScanStatus.Processing);

            queue.ForceFailed(jobId, ForcedError, UnmatchedScanFailureReason.ScanFailed);

            Assert.Equal(UnmatchedScanStatus.Failed, queue.Cancel(jobExternalId));
            Assert.False(queue.TryReadStopped(out _));
            var nextExternalId = Guid.NewGuid();
            Assert.Equal(nextExternalId, (await queue.EnqueueAsync(RootFolderPath, nextExternalId)).JobExternalId);
        }

        private static UnmatchedScanQueueService CreateQueue(TimeProvider clock) =>
            UnmatchedScanQueueEvents.CreateObserved(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object,
                clock);
    }
}
