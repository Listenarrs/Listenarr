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
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanQueueCancellationTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanQueueCancellationTests : BaseTests
    {
        private const string RootFolderPath = "/library/import";

        [Fact]
        public async Task TryCancel_QueuedJob_IsCanceledAndSignalsItsToken()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);

            var found = queue.TryCancel(jobId, out var job);

            Assert.True(found);
            Assert.NotNull(job);
            Assert.Equal("Canceled", job.Status);
            Assert.NotNull(job.CompletedAt);
            Assert.True(job.CancellationToken.IsCancellationRequested);
        }

        [Fact]
        public async Task TryCancel_RunningJob_LateResultsDoNotReplaceTheCancellation()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);
            queue.UpdateJob(jobId, "Processing");

            queue.TryCancel(jobId, out _);
            queue.UpdateJob(jobId, "Completed", new List<UnmatchedFileResult> { new() { FullPath = "/library/import/book.m4b" } });

            Assert.True(queue.TryGetJob(jobId, out var job));
            Assert.Equal("Canceled", job!.Status);
            Assert.Null(job.Results);
            Assert.False(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public async Task TryCancel_FinishedJob_KeepsItsStatus()
        {
            var queue = CreateQueue();
            var jobId = await queue.EnqueueAsync(RootFolderPath);
            queue.UpdateJob(jobId, "Completed", new List<UnmatchedFileResult>());

            var found = queue.TryCancel(jobId, out var job);

            Assert.True(found);
            Assert.Equal("Completed", job!.Status);
            Assert.False(job.CancellationToken.IsCancellationRequested);
            Assert.True(queue.TryGetLastJobForPath(RootFolderPath, out _));
        }

        [Fact]
        public void TryCancel_UnknownJob_ReturnsFalse()
        {
            var queue = CreateQueue();

            Assert.False(queue.TryCancel(Guid.NewGuid(), out var job));
            Assert.Null(job);
        }

        [Fact]
        public async Task EnqueueAsync_AfterCancellation_StartsANewJobForTheSameFolder()
        {
            var queue = CreateQueue();
            var canceledJobId = await queue.EnqueueAsync(RootFolderPath);
            queue.TryCancel(canceledJobId, out _);

            var nextJobId = await queue.EnqueueAsync(RootFolderPath);

            Assert.NotEqual(canceledJobId, nextJobId);
        }

        [Fact]
        public async Task EnqueueAsync_PurgesAnExpiredJob_AndReleasesItsCancellation()
        {
            var queue = CreateQueue();
            var expiredId = await queue.EnqueueAsync(RootFolderPath);
            queue.UpdateJob(expiredId, "Completed", new List<UnmatchedFileResult>());
            Assert.True(queue.TryGetJob(expiredId, out var expired));
            expired!.CompletedAt = DateTime.UtcNow.AddHours(-2);

            await queue.EnqueueAsync("/library/other");

            Assert.False(queue.TryGetJob(expiredId, out _));
            Assert.Throws<ObjectDisposedException>(() => expired.CancellationToken);
        }

        private static UnmatchedScanQueueService CreateQueue() =>
            new(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
    }
}
